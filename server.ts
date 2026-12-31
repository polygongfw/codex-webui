import { createHash } from "node:crypto";
import { statSync, lstatSync, createReadStream, createWriteStream, existsSync, readFileSync } from "node:fs";
import { lstat, mkdir, mkdtemp, open as openFile, readdir, realpath as realpathAsync, rm, stat } from "node:fs/promises";
import { join, relative, resolve, extname, basename, isAbsolute, sep } from "node:path";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { homedir, networkInterfaces, tmpdir } from "node:os";
import { brotliCompressSync, constants as zlibConstants, gzipSync } from "node:zlib";
import { WebSocketServer, WebSocket } from "ws";
import { defaultBrowseRoots, isDirectory, listFolders, resolveBrowsePath } from "./folder-service.js";
import { applyReviewPatch } from "./review-service.js";
import { ReviewDiffStore, parseReviewPatchRequest } from "./review-state.js";
import { unifiedDiffFromFileChanges } from "./public/codex-surfaces.js";
import { rpcErrorPayload } from "./public/bridge-errors.js";
import { createTerminalSession, normalizeTerminalResize, resolveTerminalCwd } from "./terminal-service.js";
import { readWorkspaceContextAsync } from "./workspace-context.js";
import { isSafeSearchRelativePath, resolveSafeSearchWorkspace, searchWorkspaceFiles } from "./file-search.js";
import { resolveLocalFile } from "./file-service.js";
import { expandImagePath, resolveLocalImage } from "./image-service.js";
import { isSafeUploadFilename, isSensitiveBasename, isSensitivePath, isWindowsUnsafePath, realPath, resolveAllowTempRoots } from "./security-paths.js";
import { createSidebarProjects } from "./sidebar-projects.js";
import { LiveSessionStore } from "./live-session-service.js";
import {
  clearPasswordSessionCookie,
  createPasswordSession,
  createStoredPasswordAsync,
  isAllowedBrowserRpcMethod,
  isAuthorizedHttpRequest,
  isRequestAuthorized,
  passwordSessionCookie,
  resolvePublicAsset,
  resolveSafeRegularFile,
  storedPasswordSessionSecret,
  unauthorizedResponse,
  verifyStoredPasswordAsync,
} from "./server-security.js";
import { loadStoredPassword, passwordStorePath, saveStoredPassword, type StoredPassword } from "./password-store.js";
import {
  createAccountIdentityLoader,
  fetchProfileAvatar,
  isLocalAccountRequest,
  resolveAccountIdentity,
  toPublicAccountIdentity,
} from "./profile-service.js";

const host = process.env.HOST || "127.0.0.1";
const port = Number(process.env.PORT || 8899);
const accessToken = process.env.CODEX_WEBUI_ACCESS_TOKEN || null;
const environmentPassword = process.env.CODEX_WEBUI_PASSWORD || null;
delete process.env.CODEX_WEBUI_ACCESS_TOKEN;
delete process.env.CODEX_WEBUI_PASSWORD;
delete process.env.CODEX_TUNNEL_TOKEN;
const managedPasswordPath = passwordStorePath();
let managedPassword: StoredPassword | null = environmentPassword || accessToken ? null : loadStoredPassword(managedPasswordPath);
let authSecret = environmentPassword || accessToken || storedPasswordSessionSecret(managedPassword);
let passwordSetupInProgress = false;
const normalizedHost = host.toLowerCase();
const localhostOnly = normalizedHost === "127.0.0.1" || normalizedHost === "::1" || normalizedHost === "0:0:0:0:0:0:0:1" || normalizedHost === "localhost";
const appRoot = existsSync(resolve(import.meta.dir, "public")) ? import.meta.dir : resolve(import.meta.dir, "..");
const publicDir = resolve(appRoot, "public");
const homeDir = process.env.HOME || homedir();
const projectless = process.env.CODEX_WEBUI_PROJECTLESS === "true";
const configuredReviewRoot = process.env.CODEX_WEBUI_REVIEW_ROOT || null;
const ntfyTopic = process.env.CODEX_WEBUI_NTFY_TOPIC || null;
delete process.env.CODEX_WEBUI_NTFY_TOPIC;
const ntfyUrl = (process.env.CODEX_WEBUI_NTFY_URL || "https://ntfy.sh").replace(/\/+$/, "");
if (projectless && !configuredReviewRoot) {
  throw new Error("CODEX_WEBUI_REVIEW_ROOT is required when CODEX_WEBUI_PROJECTLESS=true");
}
const defaultCwd = resolve(process.env.CODEX_WEBUI_CWD || (projectless ? homeDir : appRoot));
const uploadRoot = resolve(tmpdir(), "codex-webui-uploads");
const tempAllowRoots = [uploadRoot, resolve(tmpdir())];
const UPLOAD_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const UPLOAD_DIR_MAX_BYTES = 200 * 1024 * 1024;
const UPLOAD_TIMEOUT_MS = 60_000;
let inFlightUploadBytes = 0;

async function pruneUploadDirAsync(extraNeededBytes = 0): Promise<number> {
  const entries: Array<{ path: string; size: number; mtimeMs: number }> = [];
  let total = 0;
  try {
    const names = await readdir(uploadRoot);
    const cutoff = Date.now() - UPLOAD_MAX_AGE_MS;
    for (const name of names) {
      const p = join(uploadRoot, name);
      try {
        const st = await lstat(p);
        if (st.isSymbolicLink()) { await rm(p, { recursive: true, force: true }).catch(() => {}); continue; }
        if (st.mtimeMs < cutoff) { await rm(p, { recursive: true, force: true }).catch(() => {}); continue; }
        let entrySize = 0;
        if (st.isDirectory()) {
          for (const sub of await readdir(p)) {
            try {
              const subSt = await lstat(join(p, sub));
              if (!subSt.isSymbolicLink() && subSt.isFile()) entrySize += subSt.size;
            } catch {}
          }
        } else if (st.isFile()) {
          entrySize = st.size;
        }
        total += entrySize;
        entries.push({ path: p, size: entrySize, mtimeMs: st.mtimeMs });
      } catch {}
    }
    if (total + extraNeededBytes > UPLOAD_DIR_MAX_BYTES) {
      entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
      for (const entry of entries) {
        if (total + extraNeededBytes <= UPLOAD_DIR_MAX_BYTES) break;
        await rm(entry.path, { recursive: true, force: true }).catch(() => {});
        total -= entry.size;
      }
    }
  } catch {}
  return Math.max(0, total);
}
void pruneUploadDirAsync();
const uploadPruneTimer = setInterval(() => { void pruneUploadDirAsync(); }, 60 * 60 * 1000);
uploadPruneTimer.unref?.();

const extraAllowedRoots = (process.env.CODEX_WEBUI_ALLOWED_ROOTS || "")
  .split(process.platform === "win32" ? ";" : ":")
  .map((item) => item.trim())
  .filter(Boolean)
  .map((item) => resolve(item));
const browseRoots = [...new Set([...defaultBrowseRoots(homeDir), ...extraAllowedRoots])];
const workspaceRoots = [...new Set([...browseRoots, defaultCwd])];
const proxiedProjectRoots = [...new Set([defaultCwd, ...extraAllowedRoots])];
const proxiedWorkspaceRoots = proxiedProjectRoots;
const posixTmpRoots = process.platform === "win32" ? [resolve(tmpdir())] : [resolve(tmpdir()), resolve("/tmp")];
const imageRoots = [...new Set([...workspaceRoots, uploadRoot, ...posixTmpRoots])];
const proxiedImageRoots = [...new Set([...proxiedProjectRoots, uploadRoot])];
const allowedCodexImagePaths = new Set<string>();
const MAX_ALLOWED_CODEX_IMAGES = 1000;
function recordAllowedCodexImagePath(rawPath: unknown, cwd = defaultCwd) {
  if (typeof rawPath !== "string") return;
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.length > 8192 || trimmed.includes("\0") || /^(?:https?:|data:|blob:)/i.test(trimmed)) return;
  try {
    const expanded = expandImagePath(trimmed, homeDir);
    if (isWindowsUnsafePath(expanded) || isWindowsUnsafePath(String(cwd || ""))) return;
    const candidate = resolve(isAbsolute(expanded) ? expanded : resolve(cwd || defaultCwd, expanded));
    if (!/\.(?:avif|bmp|gif|jpe?g|png|webp)$/i.test(candidate)) return;
    const meta = lstatSync(candidate);
    if (meta.isSymbolicLink() || !meta.isFile()) return;
    const canonical = realPath(candidate);
    const key = process.platform === "win32" ? canonical.toLowerCase() : canonical;
    allowedCodexImagePaths.delete(key);
    allowedCodexImagePaths.add(key);
    while (allowedCodexImagePaths.size > MAX_ALLOWED_CODEX_IMAGES) {
      allowedCodexImagePaths.delete(allowedCodexImagePaths.values().next().value!);
    }
  } catch {}
}
function recordAllowedImagesFromItem(item: any, cwd = defaultCwd) {
  if (!item || typeof item !== "object") return;
  const itemCwd = typeof item.cwd === "string" && item.cwd.trim() ? item.cwd : cwd;
  if (item.type === "imageView" || item.type === "imageGeneration") {
    if (Array.isArray(item.imagePaths)) for (const p of item.imagePaths) recordAllowedCodexImagePath(p, itemCwd);
    for (const v of [item.path, item.imagePath, item.src, item.url, item.imageUrl, item.image_url]) {
      recordAllowedCodexImagePath(typeof v === "string" ? v : v?.url, itemCwd);
    }
  }
  if (Array.isArray(item.content)) {
    for (const part of item.content) {
      if (!part || typeof part !== "object") continue;
      if (/image/i.test(String(part.type || ""))) {
        for (const v of [part.path, part.imagePath, part.src, part.url, part.imageUrl, part.image_url]) {
          recordAllowedCodexImagePath(typeof v === "string" ? v : v?.url, itemCwd);
        }
      }
    }
  }
}
function recordAllowedImagesFromRpc(result: any, fallbackCwd = defaultCwd) {
  const threadCwd = typeof result?.thread?.cwd === "string" && result.thread.cwd.trim() ? result.thread.cwd : fallbackCwd;
  const turns = [
    ...(Array.isArray(result?.thread?.turns) ? result.thread.turns : []),
    ...(Array.isArray(result?.data) ? result.data : []),
    ...(result?.turn ? [result.turn] : []),
  ];
  for (const turn of turns) {
    if (!Array.isArray(turn?.items)) continue;
    for (const item of turn.items) recordAllowedImagesFromItem(item, threadCwd);
  }
}
const fileRoots = [...new Set([...workspaceRoots, uploadRoot, ...posixTmpRoots])];
const proxiedFileRoots = [...new Set([...proxiedProjectRoots, uploadRoot])];
const reviewRoots = [resolve(configuredReviewRoot || defaultCwd)];
const clients = new Set<WebSocket>();
const sseClients = new Set<ServerResponse>();
const terminalSessions = new Map<WebSocket, ReturnType<typeof createTerminalSession>>();
const pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
const activeServerRequests = new Set<number>();
const reviewDiffs = new ReviewDiffStore();
const sidebarProjects = createSidebarProjects(request);
const liveSessions = new LiveSessionStore();
const threadPaths = new Map<string, string>();
const threadTitles = new Map<string, string>();
let activeFileSearches = 0;
const MAX_CONCURRENT_FILE_SEARCHES = 4;
const threadCwds = new Map<string, string>();
const liveTurnFileChanges = new Map<string, Map<string, any[]>>();
const MAX_THREAD_PATHS = 2000;
const MAX_LIVE_TURN_FILE_CHANGES = 200;
const MAX_STDOUT_LINE_BYTES = 32 * 1024 * 1024;
const MAX_TERMINAL_SESSIONS = 12;
let codexSessionsRoot = resolve(homeDir, ".codex", "sessions");
let seq = 1;
let codex: ChildProcessWithoutNullStreams | null = null;
let stdoutBuffer = "";
let connected = false;
let shuttingDown = false;
let restartTimer: ReturnType<typeof setTimeout> | null = null;
let restartAttempts = 0;
let httpClosed = false;
let defaultModelConfig: { defaultModel: string | null; defaultEffort: string | null } = { defaultModel: null, defaultEffort: null };
let lastConfigRefreshAt = 0;
let lastAccountRefreshAt = 0;
let pendingConfigRefresh: Promise<void> | null = null;

async function refreshDefaultModelConfig(force = false) {
  const now = Date.now();
  if (!force && pendingConfigRefresh) return pendingConfigRefresh;
  if (force && now - lastConfigRefreshAt < 2000) return;
  lastConfigRefreshAt = now;
  const task = (async () => {
    try {
      const result = await request("config/read", { includeLayers: false });
      const cfg = result?.config;
      defaultModelConfig = {
        defaultModel: typeof cfg?.model === "string" && cfg.model.trim() ? cfg.model.trim() : null,
        defaultEffort: typeof cfg?.model_reasoning_effort === "string" && cfg.model_reasoning_effort.trim() ? cfg.model_reasoning_effort.trim() : null,
      };
    } catch {
      // Older app-server versions may not expose config/read.
    }
  })();
  pendingConfigRefresh = task.finally(() => { if (pendingConfigRefresh === task) pendingConfigRefresh = null; });
  return pendingConfigRefresh;
}
const accountLoader = createAccountIdentityLoader(async (refresh) => {
  const account = await request("account/read", { refreshToken: refresh });
  return resolveAccountIdentity(account);
});

const canonicalTempAllowRoots = resolveAllowTempRoots(tempAllowRoots);
let codexHomeDir = process.env.CODEX_HOME ? resolve(process.env.CODEX_HOME) : resolve(homeDir, ".codex");
function handleCodexExit(child: ChildProcessWithoutNullStreams, code: number | null, signal: NodeJS.Signals | null) {
  if (codex !== child) return;
  codex = null;
  connected = false;
  defaultModelConfig = { defaultModel: null, defaultEffort: null };
  accountLoader.invalidate();
  reviewDiffs.clear();
  threadCwds.clear();
  threadPaths.clear();
  threadTitles.clear();
  allowedCodexImagePaths.clear();
  liveSessions.clear();
  liveTurnFileChanges.clear();
  activeServerRequests.clear();
  pendingServerRequestPayloads.clear();
  allowedSkillPathsLocal.clear();
  allowedSkillPathsProxied.clear();
  broadcast({ type: "bridge/status", status: "disconnected", code, signal });
  for (const item of pending.values()) item.reject(new Error("Codex app-server exited"));
  pending.clear();
  if (shuttingDown) {
    maybeFinishShutdown();
    return;
  }
  const delay = Math.min(30_000, 1000 * Math.pow(2, Math.min(restartAttempts, 5)));
  restartAttempts += 1;
  if (restartTimer) clearTimeout(restartTimer);
  restartTimer = setTimeout(() => { restartTimer = null; startCodex(); }, delay);
}

function startCodex() {
  if (shuttingDown) return;
  if (codex && codex.exitCode === null) return;
  if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; }
  const codexBin = process.env.CODEX_BIN || "codex";
  const isWinCmd = process.platform === "win32" && /\.(cmd|bat)$/i.test(codexBin);
  const child = isWinCmd
    ? spawn("cmd.exe", ["/d", "/s", "/c", `""${codexBin}" app-server --stdio"`], {
        cwd: defaultCwd,
        env: process.env,
        stdio: ["pipe", "pipe", "pipe"],
        windowsVerbatimArguments: true,
      })
    : spawn(codexBin, ["app-server", "--stdio"], {
        cwd: defaultCwd,
        env: process.env,
        stdio: ["pipe", "pipe", "pipe"],
        detached: process.platform !== "win32",
      });
  codex = child;
  connected = false;
  stdoutBuffer = "";
  child.on("error", (error) => {
    console.error("[codex-webui] failed to spawn codex:", error.message);
    handleCodexExit(child, 1, null);
  });
  child.stdin.on("error", (error) => {
    console.error("[codex-webui] codex stdin error:", error.message);
  });
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    stdoutBuffer += chunk;
    let start = 0;
    for (;;) {
      const pos = stdoutBuffer.indexOf("\n", start);
      if (pos < 0) break;
      const line = stdoutBuffer.slice(start, pos).trim();
      start = pos + 1;
      if (!line) continue;
      if (line.length > MAX_STDOUT_LINE_BYTES) {
        console.error("[codex-webui] dropped oversized app-server JSON line");
        continue;
      }
      try { handleCodex(JSON.parse(line)); }
      catch (error) { console.error("[codex-webui] invalid app-server JSON:", line.slice(0, 200), error); }
    }
    if (start > 0) stdoutBuffer = stdoutBuffer.slice(start);
    if (stdoutBuffer.length > MAX_STDOUT_LINE_BYTES) {
      console.error("[codex-webui] truncated runaway app-server stdout buffer");
      stdoutBuffer = "";
    }
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (data) => console.error("[codex app-server]", String(data).trimEnd()));
  child.on("exit", (code, signal) => handleCodexExit(child, code, signal));
  initialize().catch((error) => {
    console.error("[codex-webui] initialize failed", error);
    terminateCodex();
  });
}

function terminateCodex(signal: NodeJS.Signals = "SIGTERM") {
  const child = codex;
  if (!child || child.exitCode !== null) return;
  if (process.platform === "win32" && child.pid) {
    try {
      spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore" }).on("error", () => {});
      return;
    } catch {}
  }
  if (process.platform !== "win32" && child.pid) {
    try { process.kill(-child.pid, signal); return; }
    catch { /* Fall back to terminating the wrapper process. */ }
  }
  try { child.kill(signal); } catch {}
}

function maybeFinishShutdown() {
  if (shuttingDown && httpClosed && !codex && terminalSessions.size === 0) process.exit(0);
}

function sendRaw(message: any) {
  if (shuttingDown) throw new Error("Codex WebUI is shutting down");
  startCodex();
  if (!codex || codex.stdin.destroyed) throw new Error("Codex app-server stdin unavailable");
  codex.stdin.write(JSON.stringify(message) + "\n");
}

function request(method: string, params: any = {}, timeoutMs = 30000) {
  const id = seq++;
  sendRaw({ id, method, params });
  return new Promise<any>((resolvePromise, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Codex request timed out: ${method}`));
    }, Math.max(100, timeoutMs));
    pending.set(id, {
      resolve: (value) => { clearTimeout(timer); resolvePromise(value); },
      reject: (error) => { clearTimeout(timer); reject(error); },
    });
  });
}

async function initialize() {
  const result = await request("initialize", {
    clientInfo: { name: "codex-webui", title: "Codex WebUI", version: "0.2.0" },
    capabilities: { experimentalApi: true },
  });
  sendRaw({ method: "initialized", params: {} });
  if (typeof result?.codexHome === "string") {
    codexHomeDir = resolve(result.codexHome);
    codexSessionsRoot = resolve(codexHomeDir, "sessions");
  }
  sidebarProjects.invalidate();
  await refreshDefaultModelConfig();
  connected = true;
  restartAttempts = 0;
  broadcast({ type: "bridge/status", status: "connected", info: result });
}

function handleCodex(message: any) {
  if (message.id !== undefined && ("result" in message || "error" in message)) {
    const item = pending.get(Number(message.id));
    if (item) {
      pending.delete(Number(message.id));
      if (message.error) item.reject(new Error(message.error.message || JSON.stringify(message.error)));
      else item.resolve(message.result);
      return;
    }
  }
  if (message.id !== undefined && message.method) {
    const reqId = Number(message.id);
    if (Number.isSafeInteger(reqId)) {
      activeServerRequests.add(reqId);
      while (activeServerRequests.size > 500) {
        activeServerRequests.delete(activeServerRequests.values().next().value!);
      }
    }
    broadcast({ type: "codex/request", payload: message });
    return;
  }
  if (message.method) {
    if (message.method === "serverRequest/resolved") {
      const resolvedId = Number(message.params?.requestId);
      if (Number.isSafeInteger(resolvedId)) activeServerRequests.delete(resolvedId);
    }
    if (message.method === "thread/name/updated" && typeof message.params?.threadId === "string" && typeof message.params?.name === "string") {
      const cleanName = message.params.name.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
      if (cleanName) {
        threadTitles.delete(message.params.threadId);
        threadTitles.set(message.params.threadId, cleanName);
        while (threadTitles.size > MAX_THREAD_PATHS) threadTitles.delete(threadTitles.keys().next().value!);
      }
    }
    if (message.method === "project/changed" || message.method === "thread/project/updated") sidebarProjects.invalidate();
    if (message.method === "account/updated") accountLoader.invalidate();
    if (message.method === "turn/diff/updated") reviewDiffs.record(message.params || {});
    if (message.method === "item/fileChange/patchUpdated") recordFileChangeDiff(message.params || {});
    if (message.method === "item/completed" && message.params?.item?.type === "fileChange") {
      recordFileChangeDiff({ ...message.params, itemId: message.params.item.id, changes: message.params.item.changes });
    }
    if ((message.method === "item/completed" || message.method === "item/started") && message.params?.item) {
      const itemThreadId = typeof message.params?.threadId === "string" ? message.params.threadId : "";
      recordAllowedImagesFromItem(message.params.item, (itemThreadId && threadCwds.get(itemThreadId)) || defaultCwd);
    }
    if (message.method === "turn/completed") {
      const tId = typeof message.params?.threadId === "string" ? message.params.threadId : "";
      const turnObj = message.params?.turn;
      if (tId && turnObj && typeof turnObj.id === "string") {
        recordReviewDiffsFromRpc("thread/read", { threadId: tId }, { thread: { id: tId, cwd: threadCwds.get(tId) || "", turns: [turnObj] } });
        liveTurnFileChanges.delete(`${tId}\0${turnObj.id}`);
      }
      recordAllowedImagesFromRpc(message.params, (tId && threadCwds.get(tId)) || defaultCwd);
      notifyNtfyTurnCompleted(message.params || {});
    }
    broadcast({ type: "codex/notification", payload: message });
  }
}

async function notifyNtfyTurnCompleted(params: any) {
  if (!ntfyTopic) return;
  const rawTurnId = typeof params?.turn?.id === "string" ? params.turn.id : "";
  const turnId = rawTurnId && !/[\r\n\u0000-\u001f\u007f]/.test(rawTurnId) ? rawTurnId : "";
  const threadId = typeof params?.threadId === "string" ? params.threadId : "";
  const status = String(params?.turn?.status || "completed").toLowerCase();
  const isFailed = status === "failed" || status === "error";
  const isInterrupted = status === "interrupted" || status === "aborted" || status === "cancelled" || status === "canceled";
  const titleText = isFailed ? "Codex task failed" : (isInterrupted ? "Codex task stopped" : "Codex task completed");
  const tag = isFailed ? "warning" : (isInterrupted ? "octagonal_sign" : "white_check_mark");
  const threadLabel = threadId ? (threadTitles.get(threadId) || `thread ${threadId.slice(0, 8)}`) : "";
  const body = threadLabel ? `${titleText}: ${threadLabel}` : titleText;
  let clickUrl = "";
  const rawPublicBase = (process.env.CODEX_WEBUI_PUBLIC_URL || "").trim().replace(/\/+$/, "");
  if (rawPublicBase && threadId && !/[\r\n\u0000-\u001f\u007f]/.test(rawPublicBase)) {
    try {
      const parsed = new URL(rawPublicBase);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        clickUrl = `${rawPublicBase}/?thread=${encodeURIComponent(threadId)}`;
      }
    } catch {}
  }
  const headers: Record<string, string> = {
    Title: titleText,
    Tags: tag,
    ...(turnId ? { "X-Turn-Id": turnId } : {}),
    ...(clickUrl ? { Click: clickUrl } : {}),
  };
  try {
    await fetch(`${ntfyUrl}/${encodeURIComponent(ntfyTopic)}`, {
      method: "POST",
      headers,
      body,
      signal: AbortSignal.timeout(10000),
    });
  } catch (error) {
    console.error("ntfy notification failed:", error instanceof Error ? error.message : error);
  }
}

function recordFileChangeDiff({ threadId, turnId, itemId, changes, cwd }: any) {
  const list = Array.isArray(changes) ? changes : [];
  const resolvedCwd = typeof cwd === "string" && cwd.trim() ? cwd : (typeof threadId === "string" ? threadCwds.get(threadId) || "" : "");
  let allChanges = list;
  if (typeof threadId === "string" && threadId && typeof turnId === "string" && turnId && itemId != null && String(itemId)) {
    const key = `${threadId}\0${turnId}`;
    let items = liveTurnFileChanges.get(key);
    if (!items) {
      items = new Map<string, any[]>();
    } else {
      liveTurnFileChanges.delete(key);
    }
    if (list.length) items.set(String(itemId), list);
    liveTurnFileChanges.set(key, items);
    while (liveTurnFileChanges.size > MAX_LIVE_TURN_FILE_CHANGES) {
      liveTurnFileChanges.delete(liveTurnFileChanges.keys().next().value!);
    }
    allChanges = [...items.values()].flat();
  }
  const diff = unifiedDiffFromFileChanges(allChanges, { cwd: resolvedCwd });
  if (diff) reviewDiffs.record({ threadId, turnId, diff });
}

function recordReviewDiffsFromRpc(method: string, params: any, result: any) {
  if (!["thread/read", "thread/resume", "thread/turns/list", "thread/fork"].includes(method)) return;
  const threadId = result?.thread?.id || params?.threadId;
  const turns = result?.thread?.turns || result?.data || [];
  if (typeof threadId !== "string" || !Array.isArray(turns)) return;
  const threadCwd = typeof result?.thread?.cwd === "string" && result.thread.cwd.trim() ? result.thread.cwd : (threadCwds.get(threadId) || "");
  if (threadCwd) {
    threadCwds.delete(threadId);
    threadCwds.set(threadId, threadCwd);
    while (threadCwds.size > MAX_THREAD_PATHS) threadCwds.delete(threadCwds.keys().next().value!);
  }
  for (const turn of turns) {
    const changes = (turn?.items || []).flatMap((item: any) => item?.type === "fileChange" && Array.isArray(item.changes) ? item.changes : []);
    const diff = unifiedDiffFromFileChanges(changes, { cwd: threadCwd });
    if (typeof turn?.id === "string" && diff) reviewDiffs.record({ threadId, turnId: turn.id, diff });
  }
}

function recordThreadPathsFromRpc(result: any) {
  const threads = [result?.thread, ...(Array.isArray(result?.data) ? result.data : [])].filter(Boolean);
  for (const thread of threads) {
    if (typeof thread?.id === "string" && typeof thread?.path === "string") {
      threadPaths.delete(thread.id);
      threadPaths.set(thread.id, thread.path);
      while (threadPaths.size > MAX_THREAD_PATHS) threadPaths.delete(threadPaths.keys().next().value!);
    }
    if (thread?.id && typeof thread.name === "string") {
      const title = thread.name.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
      if (title) {
        threadTitles.delete(thread.id);
        threadTitles.set(thread.id, title);
        while (threadTitles.size > MAX_THREAD_PATHS) threadTitles.delete(threadTitles.keys().next().value!);
      }
    }
    if (typeof thread?.id === "string" && typeof thread?.cwd === "string" && thread.cwd.trim()) {
      threadCwds.delete(thread.id);
      threadCwds.set(thread.id, thread.cwd);
      while (threadCwds.size > MAX_THREAD_PATHS) threadCwds.delete(threadCwds.keys().next().value!);
    }
  }
}

async function resolveThreadRolloutPath(threadId: unknown) {
  if (typeof threadId !== "string" || !threadId) throw new Error("Invalid thread id");
  let path = threadPaths.get(threadId);
  if (!path) {
    const result = await request("thread/read", { threadId, includeTurns: false });
    recordThreadPathsFromRpc(result);
    path = threadPaths.get(threadId);
  }
  if (!path) return null;
  let canonRoot = resolve(codexSessionsRoot);
  let canonPath = resolve(path);
  try { canonRoot = realPath(canonRoot); canonPath = realPath(canonPath); } catch {}
  const child = relative(canonRoot, canonPath);
  const safePath = child && child !== ".." && !child.startsWith(`..${sep}`) && !isAbsolute(child) ? resolveSafeRegularFile(canonRoot, child) : null;
  if (!safePath) throw new Error("Thread rollout is outside the Codex sessions directory");
  return safePath;
}

async function readLiveThread(threadId: unknown) {
  const safePath = await resolveThreadRolloutPath(threadId);
  if (!safePath) return { active: false, turn: null, lastEventAt: null };
  return liveSessions.read(safePath);
}

async function readThreadUsage(threadId: unknown) {
  const safePath = await resolveThreadRolloutPath(threadId);
  if (!safePath) return { tokenUsage: null, turnUsage: {} };
  return liveSessions.readUsageAsync(safePath);
}

const THREAD_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_QUEUE_MESSAGE_CHARS = 12_000;
const QUEUE_CLI_TIMEOUT_MS = 15_000;
const QUEUE_CLI_MAX_OUTPUT_BYTES = 16_384;

function queueThreadMessage(threadId: unknown, message: unknown): Promise<{ queued: true; queueId: string | null; threadId: string }> {
  const cleanId = typeof threadId === "string" ? threadId.trim() : "";
  if (!THREAD_UUID_RE.test(cleanId)) {
    return Promise.reject(new Error("Invalid thread id"));
  }
  if (typeof message !== "string") {
    return Promise.reject(new Error("Invalid message"));
  }
  const cleanMessage = message.replace(/\u0000/g, "");
  if (!cleanMessage.trim()) {
    return Promise.reject(new Error("Message is empty"));
  }
  if (cleanMessage.length > MAX_QUEUE_MESSAGE_CHARS) {
    return Promise.reject(new Error(`Message is too long to queue (max ${MAX_QUEUE_MESSAGE_CHARS} characters)`));
  }
  const codexBin = process.env.CODEX_BIN || "codex";
  if (process.platform === "win32" && /\.(cmd|bat)$/i.test(codexBin)) {
    return Promise.reject(new Error("Queueing requires the codex.exe binary"));
  }
  return new Promise((resolvePromise, rejectPromise) => {
    let settled = false;
    let stdout = "";
    let stderr = "";
    const finish = (err?: Error, result?: { queued: true; queueId: string | null; threadId: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) rejectPromise(err);
      else resolvePromise(result!);
    };
    const child = spawn(codexBin, ["queue", "--thread", cleanId, `--message=${cleanMessage}`], {
      cwd: defaultCwd,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      finish(new Error("Timed out queueing message"));
    }, QUEUE_CLI_TIMEOUT_MS);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      if (stdout.length < QUEUE_CLI_MAX_OUTPUT_BYTES) stdout += chunk.slice(0, QUEUE_CLI_MAX_OUTPUT_BYTES - stdout.length);
    });
    child.stderr.on("data", (chunk) => {
      if (stderr.length < QUEUE_CLI_MAX_OUTPUT_BYTES) stderr += chunk.slice(0, QUEUE_CLI_MAX_OUTPUT_BYTES - stderr.length);
    });
    child.on("error", (error) => finish(new Error(`Could not run codex queue: ${error.message}`)));
    child.on("close", (code) => {
      if (code === 0) {
        const match = stdout.match(/Queued message\s+([0-9a-f-]{36})/i);
        finish(undefined, { queued: true, queueId: match ? match[1] : null, threadId: cleanId });
      } else {
        const detail = (stderr || stdout).trim().split(/\r?\n/).find(Boolean) || `codex queue exited with code ${code}`;
        finish(new Error(detail.slice(0, 260)));
      }
    });
  });
}

const THREAD_SEARCH_MAX_FILES = 200;
const THREAD_SEARCH_MAX_DIRS = 500;
const THREAD_SEARCH_MAX_MATCHES = 50;
const THREAD_SEARCH_MAX_BYTES_PER_FILE = 6 * 1024 * 1024;
const THREAD_SEARCH_MAX_LINE_BYTES = 2 * 1024 * 1024;
const THREAD_SEARCH_CHUNK_BYTES = 512 * 1024;
const THREAD_SEARCH_BUDGET_MS = 2500;
const THREAD_SEARCH_MAX_CONCURRENT = 2;
const CJK_CHAR_RE = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;
let activeThreadSearches = 0;
const THREAD_FILENAME_UUID_RE = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i;
const SYNTHETIC_USER_PREFIX_RE = /^(?:<(?:permissions|environment_context|collaboration_mode|skills_instructions|user_instructions|workspace_roots|recommended_skills|tool_list)\b|#\s*AGENTS\.md instructions)/i;

function isInsideCanonicalRoot(candidate: string, canonRoot: string) {
  const a = process.platform === "win32" ? candidate.toLowerCase() : candidate;
  const b = process.platform === "win32" ? canonRoot.toLowerCase() : canonRoot;
  return a === b || a.startsWith(b.endsWith(sep) ? b : b + sep);
}

function extractSearchTextParts(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const part of content) {
    if (typeof part === "string") { parts.push(part); continue; }
    if (!part || typeof part !== "object") continue;
    const text = (part as any).text || (part as any).input_text || (part as any).output_text || "";
    if (typeof text === "string" && text) parts.push(text);
  }
  return parts.join("\n");
}

function makeSearchSnippet(text: string, needleLower: string): string | null {
  // Walk codepoints safely so Unicode case folding length changes do not skew snippet offsets.
  const idx = text.toLowerCase().indexOf(needleLower);
  if (idx < 0) return null;
  const collapsed = text.replace(/\s+/g, " ");
  const before = text.slice(0, Math.min(idx, text.length)).replace(/\s+/g, " ").length;
  const start = Math.max(0, before - 34);
  const end = Math.min(collapsed.length, before + Math.max(needleLower.length, 1) + 56);
  return `${start > 0 ? "…" : ""}${collapsed.slice(start, end).trim()}${end < collapsed.length ? "…" : ""}`;
}

async function collectRolloutFiles(root: string, deadline: number, signal?: AbortSignal): Promise<{ files: Array<{ path: string; rel: string; mtimeMs: number }>; truncated: boolean }> {
  const files: Array<{ path: string; rel: string; mtimeMs: number }> = [];
  const stack: string[] = [root];
  let visitedDirs = 0;
  let truncated = false;
  while (stack.length) {
    if (signal?.aborted || Date.now() >= deadline || visitedDirs >= THREAD_SEARCH_MAX_DIRS) { truncated = true; break; }
    const dir = stack.pop()!;
    visitedDirs += 1;
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { continue; }
    const subdirs: string[] = [];
    for (const ent of entries) {
      if (signal?.aborted || Date.now() >= deadline) { truncated = true; break; }
      if (ent.isSymbolicLink()) continue;
      const full = join(dir, ent.name);
      if (ent.isDirectory()) {
        subdirs.push(full);
      } else if (ent.isFile() && ent.name.endsWith(".jsonl")) {
        if (files.length >= THREAD_SEARCH_MAX_FILES * 4) { truncated = true; break; }
        try {
          const st = await lstat(full);
          if (st.isSymbolicLink() || !st.isFile()) continue;
          files.push({ path: full, rel: relative(root, full), mtimeMs: st.mtimeMs });
        } catch {}
      }
    }
    // Push ascending so stack.pop() visits newest YYYY/MM/DD directories first.
    subdirs.sort((a, b) => a.localeCompare(b));
    for (const sd of subdirs) stack.push(sd);
    if (files.length >= THREAD_SEARCH_MAX_FILES * 4) { truncated = true; break; }
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  if (files.length > THREAD_SEARCH_MAX_FILES) truncated = true;
  return { files: files.slice(0, THREAD_SEARCH_MAX_FILES), truncated };
}

async function searchRolloutFile(fullPath: string, filename: string, needleLower: string, deadline: number, signal?: AbortSignal): Promise<{ id: string; snippet: string; role: string } | null> {
  const fh = await openFile(fullPath, "r");
  let threadId = filename.match(THREAD_FILENAME_UUID_RE)?.[1] || "";
  try {
    const st = await fh.stat();
    const limit = Math.min(st.size, THREAD_SEARCH_MAX_BYTES_PER_FILE);
    // Read the newest tail when rollout files exceed the per-file byte budget.
    const tailStart = Math.max(0, st.size - limit);
    if (tailStart > 0 && !threadId) {
      const headLen = Math.min(tailStart, 65536);
      const headBuf = Buffer.alloc(headLen);
      const { bytesRead: headRead } = await fh.read(headBuf, 0, headLen, 0);
      if (headRead > 0) {
        const nl = headBuf.indexOf(0x0a);
        const metaLine = (nl >= 0 ? headBuf.subarray(0, nl) : headBuf.subarray(0, headRead)).toString("utf8");
        if (metaLine.includes('"session_meta"')) {
          try {
            const parsed = JSON.parse(metaLine);
            if (parsed?.type === "session_meta" && typeof parsed?.payload?.id === "string") threadId = parsed.payload.id;
          } catch {}
        }
      }
    }
    let offset = tailStart > 0 ? tailStart - 1 : 0;
    const skipFirstPartialLine = tailStart > 0;
    let skippedFirst = false;
    const hitEof = true;
    const buf = Buffer.alloc(Math.min(THREAD_SEARCH_CHUNK_BYTES, Math.max(limit, 1)));
    let lineBuf: Buffer = Buffer.alloc(0);
    let droppingOversizedLine = false;
    const checkLine = (raw: Buffer): { id: string; snippet: string; role: string } | null => {
      if (!raw.length) return null;
      const line = raw.toString("utf8");
      if (!threadId && line.includes('"session_meta"')) {
        try {
          const parsed = JSON.parse(line);
          if (parsed?.type === "session_meta" && typeof parsed?.payload?.id === "string") {
            threadId = parsed.payload.id;
            return null;
          }
        } catch {}
      }
      if (!threadId) return null;
      // Fast fixed-string filters BEFORE allocating line.toLowerCase().
      if (!line.includes('"user_message"') && !line.includes('"UserMessage"') && !line.includes('"message"')) return null;
      if (!line.toLowerCase().includes(needleLower)) return null;
      let parsed: any;
      try { parsed = JSON.parse(line); } catch { return null; }
      let text = "";
      let role = "";
      if (parsed?.type === "event_msg" && parsed.payload?.type === "user_message" && typeof parsed.payload.message === "string") {
        text = parsed.payload.message;
        role = "user";
      } else if (parsed?.type === "event_msg" && parsed.payload?.type === "item_completed" && parsed.payload?.item?.type === "UserMessage") {
        text = extractSearchTextParts(parsed.payload.item.content);
        role = "user";
      } else if (parsed?.type === "response_item" && parsed.payload?.type === "message" && parsed.payload.role === "assistant") {
        text = extractSearchTextParts(parsed.payload.content);
        role = "assistant";
      } else if (parsed?.type === "response_item" && parsed.payload?.type === "message" && parsed.payload.role === "user") {
        text = extractSearchTextParts(parsed.payload.content);
        if (SYNTHETIC_USER_PREFIX_RE.test(text.trimStart())) return null;
        role = "user";
      }
      if (!text) return null;
      const snippet = makeSearchSnippet(text, needleLower);
      return snippet ? { id: threadId, snippet, role } : null;
    };
    while (offset < st.size) {
      if (signal?.aborted || Date.now() >= deadline) return null;
      const want = Math.min(buf.length, st.size - offset);
      const { bytesRead } = await fh.read(buf, 0, want, offset);
      if (bytesRead <= 0) break;
      offset += bytesRead;
      let start = 0;
      const slice = buf.subarray(0, bytesRead);
      while (start < slice.length) {
        const nl = slice.indexOf(0x0a, start);
        if (nl < 0) {
          if (!droppingOversizedLine) {
            const tailPart = slice.subarray(start);
            if (lineBuf.length + tailPart.length > THREAD_SEARCH_MAX_LINE_BYTES) {
              lineBuf = Buffer.alloc(0);
              droppingOversizedLine = true;
            } else {
              lineBuf = lineBuf.length ? Buffer.concat([lineBuf, tailPart]) : Buffer.from(tailPart);
            }
          }
          break;
        }
        if (skipFirstPartialLine && !skippedFirst) {
          skippedFirst = true;
          lineBuf = Buffer.alloc(0);
          droppingOversizedLine = false;
          start = nl + 1;
          continue;
        }
        if (!droppingOversizedLine) {
          const piece = slice.subarray(start, nl);
          const fullLine = lineBuf.length ? Buffer.concat([lineBuf, piece]) : piece;
          lineBuf = Buffer.alloc(0);
          const hit = checkLine(fullLine);
          if (hit) return hit;
        } else {
          droppingOversizedLine = false;
        }
        start = nl + 1;
      }
      if (offset < st.size) await new Promise((r) => setImmediate(r));
    }
    if (hitEof && (!skipFirstPartialLine || skippedFirst) && !droppingOversizedLine && lineBuf.length) return checkLine(lineBuf);
    return null;
  } finally {
    await fh.close().catch(() => {});
  }
}

async function searchThreadRollouts(rawQuery: string, signal?: AbortSignal) {
  const query = Array.from(String(rawQuery || "").trim()).slice(0, 120).join("");
  const minLen = CJK_CHAR_RE.test(query) ? 1 : 2;
  if (query.length < minLen) return { query, matches: [], truncated: false };
  if (activeThreadSearches >= THREAD_SEARCH_MAX_CONCURRENT) {
    throw Object.assign(new Error("Search busy, try again"), { code: "SEARCH_BUSY" });
  }
  activeThreadSearches += 1;
  try {
    const deadline = Date.now() + THREAD_SEARCH_BUDGET_MS;
    let canonRoot = resolve(codexSessionsRoot);
    try { canonRoot = await realpathAsync(canonRoot); } catch { return { query, matches: [], truncated: false }; }
    const { files, truncated: collectTruncated } = await collectRolloutFiles(canonRoot, deadline, signal);
    const needleLower = query.toLowerCase();
    const matches: Array<{ id: string; snippet: string; role: string }> = [];
    const seenIds = new Set<string>();
    let truncated = collectTruncated;
    for (let i = 0; i < files.length; i += 1) {
      if (signal?.aborted) break;
      if (Date.now() >= deadline || matches.length >= THREAD_SEARCH_MAX_MATCHES) { truncated = true; break; }
      const file = files[i];
      try {
        const meta = await lstat(file.path);
        if (meta.isSymbolicLink() || !meta.isFile()) continue;
        const safePath = await realpathAsync(file.path);
        if (!isInsideCanonicalRoot(safePath, canonRoot)) continue;
        const hit = await searchRolloutFile(safePath, basename(safePath), needleLower, deadline, signal);
        if (hit && !seenIds.has(hit.id)) {
          seenIds.add(hit.id);
          matches.push(hit);
        }
      } catch {}
      await new Promise((r) => setImmediate(r));
    }
    return { query, matches, truncated };
  } finally {
    activeThreadSearches = Math.max(0, activeThreadSearches - 1);
  }
}

const MAX_WS_BUFFERED_BYTES = 8 * 1024 * 1024;
function broadcast(data: any) {
  const text = JSON.stringify(data);
  for (const client of clients) {
    if (client.readyState !== WebSocket.OPEN) continue;
    if (client.bufferedAmount > MAX_WS_BUFFERED_BYTES) { client.terminate(); clients.delete(client); continue; }
    try { client.send(text); } catch {}
  }
  for (const client of sseClients) {
    if (client.writableEnded || client.destroyed) {
      sseClients.delete(client);
      continue;
    }
    if (client.writableLength > MAX_WS_BUFFERED_BYTES) {
      try { client.destroy(); } catch {}
      sseClients.delete(client);
      continue;
    }
    try { client.write(`data: ${text}\n\n`); } catch { try { client.destroy(); } catch {} sseClients.delete(client); }
  }
}

const allowedSkillPathsLocal = new Set<string>();
const allowedSkillPathsProxied = new Set<string>();
const MAX_ALLOWED_SKILL_PATHS = 500;
const ALLOWED_MENTION_SCHEMES = /^(?:app|plugin):\/\/[A-Za-z0-9._~:/@%+=-]+$/;

function skillRootPrefixes() {
  const raw = [
    resolve(codexHomeDir, "skills"),
    resolve(codexHomeDir, "plugins", "cache"),
    resolve(homeDir, ".codex", "skills"),
    resolve(homeDir, ".codex", "plugins", "cache"),
    resolve(homeDir, ".agents", "skills"),
  ];
  const out: string[] = [];
  for (const p of raw) {
    let canon = p;
    try { canon = realPath(p); } catch {}
    const key = process.platform === "win32" ? canon.toLowerCase() : canon;
    if (!out.includes(key)) out.push(key);
  }
  return out;
}

function isInsideRootKey(candidate: string, root: string): boolean {
  const a = process.platform === "win32" ? candidate.toLowerCase() : candidate;
  const b = process.platform === "win32" ? root.toLowerCase() : root;
  return a === b || a.startsWith(b.endsWith(sep) ? b : b + sep);
}

function normalizeSkillPathKey(p: string, baseCwd = defaultCwd): string {
  const resolved = isAbsolute(p) ? resolve(p) : resolve(baseCwd, p);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function verifyRegularSkillFile(rawPath: string, baseCwd: string, { requireCachedIn, allowUnregistered = false }: { requireCachedIn?: Set<string>; allowUnregistered?: boolean } = {}): string | null {
  if (!rawPath || rawPath.length > 1024 || /[\u0000-\u001f\u007f]/.test(rawPath) || isWindowsUnsafePath(rawPath)) return null;
  const resolved = isAbsolute(rawPath) ? resolve(rawPath) : resolve(baseCwd, rawPath);
  if (isSensitiveBasename(basename(resolved))) return null;
  let meta;
  try { meta = lstatSync(resolved); } catch { return null; }
  if (meta.isSymbolicLink() || !meta.isFile()) return null;
  let canon: string;
  try { canon = realPath(resolved); } catch { return null; }
  if (basename(canon).toLowerCase() !== "skill.md") return null;
  let canonMeta;
  try { canonMeta = statSync(canon); } catch { return null; }
  if (!canonMeta.isFile()) return null;
  const key = process.platform === "win32" ? canon.toLowerCase() : canon;
  const prefixes = skillRootPrefixes();
  const relFromSkillRoot = prefixes.find(prefix => key !== prefix && key.startsWith(prefix.endsWith(sep) ? prefix : prefix + sep));
  if (relFromSkillRoot) {
    const suffix = canon.slice(relFromSkillRoot.length).replace(/^[\\/]+/, "");
    const segs = suffix.split(/[\\/]+/).filter(Boolean);
    const forbiddenInner = new Set([".ssh", ".aws", ".gnupg", ".kube", ".azure", ".gcp"]);
    if (segs.some(s => forbiddenInner.has(s.toLowerCase()) || isSensitiveBasename(s))) return null;
    if (requireCachedIn && !requireCachedIn.has(key)) return null;
    return canon;
  }
  if (isSensitivePath(canon, { canonicalAllowTempRoots: canonicalTempAllowRoots })) return null;
  if (allowUnregistered) {
    let canonBase = resolve(baseCwd);
    try { canonBase = realPath(canonBase); } catch {}
    if (!isInsideRootKey(canon, canonBase)) return null;
    return canon;
  }
  if (requireCachedIn && !requireCachedIn.has(key)) return null;
  if (!requireCachedIn && !allowedSkillPathsLocal.has(key)) return null;
  return canon;
}

function recordAllowedSkillPath(p: unknown, { isProxied = false, baseCwd = defaultCwd } = {}) {
  if (typeof p !== "string" || !p.trim()) return;
  const canon = verifyRegularSkillFile(p.trim(), baseCwd, { allowUnregistered: true });
  if (!canon) return;
  const store = isProxied ? allowedSkillPathsProxied : allowedSkillPathsLocal;
  const key = normalizeSkillPathKey(canon, baseCwd);
  store.delete(key);
  if (store.size >= MAX_ALLOWED_SKILL_PATHS) {
    const first = store.values().next().value;
    if (first) store.delete(first);
  }
  store.add(key);
}

function sanitizeTurnInputPartSecurity(part: any, reqCwd: string, isProxied: boolean): any {
  if (!part || typeof part !== "object") return part;
  if (part.type === "skill") {
    const rawName = typeof part.name === "string" ? part.name.trim() : "";
    const rawPath = typeof part.path === "string" ? part.path.trim() : "";
    if (!rawName || rawName.length > 200 || /[\u0000-\u001f\u007f]/.test(rawName)) throw new Error("Invalid skill name");
    const store = isProxied ? allowedSkillPathsProxied : undefined;
    const verified = verifyRegularSkillFile(rawPath, reqCwd, store ? { requireCachedIn: store } : {});
    if (!verified) throw new Error("Skill path is not allowed");
    return { type: "skill", name: rawName, path: verified };
  }
  if (part.type === "mention") {
    const rawName = typeof part.name === "string" ? part.name.trim() : "";
    const rawPath = typeof part.path === "string" ? part.path.trim() : "";
    if (!rawName || rawName.length > 200 || /[\u0000-\u001f\u007f]/.test(rawName)) throw new Error("Invalid mention name");
    if (!rawPath || rawPath.length > 1024 || /[\u0000-\u001f\u007f]/.test(rawPath)) throw new Error("Invalid mention path");
    if (ALLOWED_MENTION_SCHEMES.test(rawPath)) return { type: "mention", name: rawName, path: rawPath };
    let candidate = rawPath;
    if (/^file:\/\//i.test(candidate)) {
      try {
        const u = new URL(candidate);
        if (u.host && u.host !== "localhost") throw new Error("Invalid mention path");
        candidate = decodeURIComponent(u.pathname);
        if (process.platform === "win32" && /^\/[A-Za-z]:/.test(candidate)) candidate = candidate.slice(1);
      } catch {
        throw new Error("Invalid mention path");
      }
    }
    if (isWindowsUnsafePath(candidate)) throw new Error("Mention path is not allowed");
    const resolved = isAbsolute(candidate) ? resolve(candidate) : resolve(reqCwd, candidate);
    let meta;
    try { meta = lstatSync(resolved); } catch { throw new Error("Mention path is not allowed"); }
    if (meta.isSymbolicLink()) throw new Error("Mention path is not allowed");
    let canon: string;
    try { canon = realPath(resolved); } catch { throw new Error("Mention path is not allowed"); }
    const allowedBoundaries = (isProxied ? proxiedWorkspaceRoots : workspaceRoots).map(r => {
      try { return realPath(r); } catch { return resolve(r); }
    });
    if (!allowedBoundaries.some(b => isInsideRootKey(canon, b))) throw new Error("Mention path is not allowed");
    if (isSensitivePath(canon, { canonicalAllowTempRoots: canonicalTempAllowRoots })) throw new Error("Mention path is not allowed");
    return { type: "mention", name: rawName, path: canon };
  }
  if (!isProxied || !/image/i.test(String(part.type || ""))) return part;
  const candidate = typeof part.path === "string" ? part.path : (typeof part.url === "string" && !/^(?:https?:|data:|blob:)/i.test(part.url) ? part.url : "");
  if (!candidate) return part;
  const verified = resolveLocalImage(candidate, {
    cwd: reqCwd,
    home: homeDir,
    allowedRoots: proxiedImageRoots,
    allowTempRoots: tempAllowRoots,
  });
  return typeof part.path === "string" ? { ...part, path: verified.path } : part;
}

const PROXIED_CWD_RPC_METHODS = new Set(["thread/start", "thread/fork", "thread/resume", "turn/start", "turn/steer"]);

function validateProxiedRpcParams(method: string, params: any) {
  if (!PROXIED_CWD_RPC_METHODS.has(method)) return;
  if (typeof params.cwd === "string" && params.cwd.trim()) {
    params.cwd = resolveBrowsePath(params.cwd, proxiedWorkspaceRoots, homeDir, { allowTempRoots: tempAllowRoots });
  }
  // Prevent proxied clients from self-authorizing arbitrary host images/skills/mentions via turn/start or turn/steer inputs.
  if ((method === "turn/start" || method === "turn/steer") && Array.isArray(params.input)) {
    const reqCwd = typeof params.cwd === "string" && params.cwd.trim() ? params.cwd : defaultCwd;
    params.input = params.input.map((part: any) => sanitizeTurnInputPartSecurity(part, reqCwd, true));
  }
}

function projectSkillsListResult(result: any, { isProxied = false, clearFirst = false } = {}) {
  if (clearFirst) (isProxied ? allowedSkillPathsProxied : allowedSkillPathsLocal).clear();
  const entries = Array.isArray(result?.data) ? result.data : [];
  return {
    data: entries.map((entry: any) => {
      const entryCwd = typeof entry?.cwd === "string" ? entry.cwd : defaultCwd;
      return {
        cwd: entryCwd,
        skills: (Array.isArray(entry?.skills) ? entry.skills : [])
          .filter((s: any) => s && typeof s.name === "string" && typeof s.path === "string")
          .map((s: any) => {
            const enabled = s?.enabled !== false;
            if (enabled) recordAllowedSkillPath(s.path, { isProxied, baseCwd: entryCwd });
            return {
              name: s.name,
              displayName: typeof s?.interface?.displayName === "string" && s.interface.displayName.trim() ? s.interface.displayName.trim() : null,
              description: typeof s?.interface?.shortDescription === "string" && s.interface.shortDescription.trim()
                ? s.interface.shortDescription.trim()
                : (typeof s?.shortDescription === "string" && s.shortDescription.trim() ? s.shortDescription.trim() : (typeof s?.description === "string" ? s.description.slice(0, 300) : "")),
              scope: typeof s?.scope === "string" ? s.scope : "user",
              enabled,
              pluginId: typeof s?.pluginId === "string" ? s.pluginId : null,
              path: s.path,
              defaultPrompt: typeof s?.interface?.defaultPrompt === "string" ? s.interface.defaultPrompt.slice(0, 512) : null,
            };
          }),
        errors: Array.isArray(entry?.errors) ? entry.errors.slice(0, 20).map((e: any) => ({
          path: typeof e?.path === "string" ? basename(e.path) : "",
          message: typeof e?.message === "string" ? e.message.slice(0, 200) : "",
        })) : [],
      };
    }),
  };
}

function projectPluginInstalledResult(result: any) {
  const marketplaces = Array.isArray(result?.marketplaces) ? result.marketplaces : [];
  return {
    marketplaces: marketplaces.map((m: any) => ({
      name: typeof m?.name === "string" ? m.name : "plugins",
      displayName: typeof m?.interface?.displayName === "string" ? m.interface.displayName : null,
      plugins: (Array.isArray(m?.plugins) ? m.plugins : [])
        .filter((p: any) => p && typeof p.id === "string" && typeof p.name === "string")
        .map((p: any) => ({
          id: p.id,
          name: p.name,
          displayName: typeof p?.interface?.displayName === "string" && p.interface.displayName.trim() ? p.interface.displayName.trim() : p.name,
          shortDescription: typeof p?.interface?.shortDescription === "string" ? p.interface.shortDescription.slice(0, 300) : "",
          category: typeof p?.interface?.category === "string" ? p.interface.category : null,
          installed: typeof p.installed === "boolean" ? p.installed : true,
          enabled: p.enabled !== false,
          version: typeof p.localVersion === "string" ? p.localVersion : (typeof p.version === "string" ? p.version : null),
        })),
    })),
  };
}

function projectAppInstalledResult(result: any) {
  const apps = Array.isArray(result?.apps) ? result.apps : [];
  return {
    apps: apps
      .filter((a: any) => a && typeof a.id === "string")
      .map((a: any) => ({
        id: a.id,
        name: typeof a.runtimeName === "string" && a.runtimeName.trim() ? a.runtimeName.trim() : a.id,
        enabled: a.enabled !== false,
        callable: Boolean(a.callable),
      })),
  };
}

function sanitizeMcpErrorText(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  return raw
    .replace(/\b(Bearer|Basic|Token)\s+[^\s"',;]+/gi, "$1 [redacted]")
    .replace(/(https?:\/\/)([^/@\s:]+):([^/@\s]+)@/gi, "$1[redacted]@")
    .replace(/((?:x-api-key|authorization|api[_-]?key|access[_-]?token|client[_-]?secret|secret|password)\s*[:=]\s*)[^\s&"',;]+/gi, "$1[redacted]")
    .replace(/([?&](?:token|api[_-]?key|access[_-]?token|client[_-]?secret|secret|password|key)=)[^&\s"']+/gi, "$1[redacted]")
    .slice(0, 260);
}

function projectMcpServerStatusResult(result: any) {
  const data = Array.isArray(result?.data) ? result.data : [];
  return {
    data: data.map((s: any) => ({
      name: typeof s?.name === "string" ? s.name : "MCP",
      serverInfo: s?.serverInfo && typeof s.serverInfo === "object"
        ? {
            title: typeof s.serverInfo.title === "string" ? s.serverInfo.title : null,
            version: typeof s.serverInfo.version === "string" ? s.serverInfo.version : null,
          }
        : null,
      runtimeStatus: typeof s?.runtimeStatus === "string" ? s.runtimeStatus : null,
      authStatus: typeof s?.authStatus === "string" ? s.authStatus : "unknown",
      toolCount: s?.tools && typeof s.tools === "object" ? Object.keys(s.tools).length : (Number.isInteger(s?.toolCount) ? s.toolCount : 0),
      toolsError: sanitizeMcpErrorText(s?.toolsError),
    })),
    nextCursor: typeof result?.nextCursor === "string" ? result.nextCursor : null,
  };
}

async function dispatchBrowserMessage(message: any, { isProxied = false } = {}) {
  const id = message?.id;
  if (message?.type === "rpc") {
    try {
      if (!isAllowedBrowserRpcMethod(message.method)) throw new Error("RPC method is not available to browser clients");
      let params = message.params && typeof message.params === "object" && !Array.isArray(message.params) ? { ...message.params } : {};
      if (message.method === "thread/name/set") {
        if (typeof params.threadId !== "string" || !params.threadId.trim()) throw new Error("Invalid thread id");
        const cleanName = Array.from(String(params.name ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim()).slice(0, 110).join("");
        if (!cleanName) throw new Error("Invalid chat title");
        params = { threadId: params.threadId.trim(), name: cleanName };
      } else if (message.method === "thread/compact/start" || message.method === "thread/archive" || message.method === "thread/unarchive") {
        const cleanId = typeof params.threadId === "string" ? params.threadId.trim() : "";
        if (!cleanId || cleanId.length > 256 || /[\u0000-\u001f\u007f]/.test(cleanId)) throw new Error("Invalid thread id");
        params = { threadId: cleanId };
      } else if (message.method === "threadSection/list") {
        const rawLimit = Number(params.limit);
        const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(100, Math.floor(rawLimit))) : 50;
        params = {
          limit,
          ...(typeof params.cursor === "string" && params.cursor ? { cursor: params.cursor } : {}),
        };
      } else if (message.method === "threadSection/create") {
        const cleanSection = Array.from(String(params.name ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim()).slice(0, 60).join("");
        if (!cleanSection) throw new Error("Invalid section name");
        params = { name: cleanSection };
      } else if (message.method === "threadSection/update") {
        const sectionId = typeof params.sectionId === "string" ? params.sectionId.trim() : "";
        if (!sectionId || sectionId.length > 256 || /[\u0000-\u001f\u007f]/.test(sectionId)) throw new Error("Invalid section id");
        if (typeof params.name !== "string") throw new Error("Invalid section name");
        const cleanSection = Array.from(params.name.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim()).slice(0, 60).join("");
        if (!cleanSection) throw new Error("Invalid section name");
        params = { sectionId, name: cleanSection };
      } else if (message.method === "threadSection/delete") {
        const sectionId = typeof params.sectionId === "string" ? params.sectionId.trim() : "";
        if (!sectionId || sectionId.length > 256 || /[\u0000-\u001f\u007f]/.test(sectionId)) throw new Error("Invalid section id");
        params = { sectionId };
      } else if (message.method === "config/mcpServer/reload") {
        params = {};
      } else if (message.method === "thread/section/move") {
        const cleanId = typeof params.threadId === "string" ? params.threadId.trim() : "";
        if (!cleanId || cleanId.length > 256 || /[\u0000-\u001f\u007f]/.test(cleanId)) throw new Error("Invalid thread id");
        const rawSec = params.sectionId === null ? null : (typeof params.sectionId === "string" ? params.sectionId.trim() : undefined);
        if (rawSec === undefined || (rawSec !== null && (!rawSec || rawSec.length > 256 || /[\u0000-\u001f\u007f]/.test(rawSec)))) throw new Error("Invalid section id");
        const rawBefore = typeof params.beforeThreadId === "string" ? params.beforeThreadId.trim() : "";
        const beforeThreadId = rawBefore && rawBefore.length <= 256 && !/[\u0000-\u001f\u007f]/.test(rawBefore) ? rawBefore : null;
        params = { threadId: cleanId, sectionId: rawSec, ...(beforeThreadId ? { beforeThreadId } : {}) };
      } else if (message.method === "mcpServerStatus/list") {
        params = {
          detail: "toolsAndAuthOnly",
          ...(typeof params.threadId === "string" && params.threadId.trim() ? { threadId: params.threadId.trim() } : {}),
          ...(typeof params.cursor === "string" && params.cursor ? { cursor: params.cursor } : {}),
        };
      } else if (message.method === "skills/list") {
        const rawCwds = Array.isArray(params.cwds) ? params.cwds.filter((c: any) => typeof c === "string" && c.trim() && c.length <= 1024).slice(0, 5) : [];
        const allowedRoots = isProxied ? proxiedWorkspaceRoots : workspaceRoots;
        const cwds = rawCwds.map((c: string) => {
          if (isWindowsUnsafePath(c) || /[\u0000-\u001f\u007f]/.test(c)) throw new Error("Invalid workspace path");
          return isProxied ? resolveBrowsePath(c, allowedRoots, homeDir, { allowTempRoots: tempAllowRoots }) : c.trim();
        });
        params = {
          ...(cwds.length ? { cwds } : {}),
          ...(params.forceReload === true ? { forceReload: true } : {}),
        };
      } else if (message.method === "plugin/installed") {
        const rawCwds = Array.isArray(params.cwds) ? params.cwds.filter((c: any) => typeof c === "string" && c.trim() && c.length <= 1024).slice(0, 5) : [];
        const allowedRoots = isProxied ? proxiedWorkspaceRoots : workspaceRoots;
        const cwds = rawCwds.map((c: string) => {
          if (isWindowsUnsafePath(c) || /[\u0000-\u001f\u007f]/.test(c)) throw new Error("Invalid workspace path");
          return isProxied ? resolveBrowsePath(c, allowedRoots, homeDir, { allowTempRoots: tempAllowRoots }) : c.trim();
        });
        params = cwds.length ? { cwds } : {};
      } else if (message.method === "app/installed") {
        const cleanId = typeof params.threadId === "string" ? params.threadId.trim() : "";
        params = {
          ...(cleanId && cleanId.length <= 256 && !/[\u0000-\u001f\u007f]/.test(cleanId) ? { threadId: cleanId } : {}),
          ...(params.forceRefresh === true ? { forceRefresh: true } : {}),
        };
      } else if (message.method === "review/start") {
        const cleanId = typeof params.threadId === "string" ? params.threadId.trim() : "";
        if (!cleanId || cleanId.length > 256 || /[\u0000-\u001f\u007f]/.test(cleanId)) throw new Error("Invalid thread id");
        if (params.delivery !== undefined && params.delivery !== null && params.delivery !== "inline") throw new Error("Invalid review delivery");
        if (params.target !== undefined && (!params.target || typeof params.target !== "object" || Array.isArray(params.target))) throw new Error("Invalid review target");
        const rawTarget = params.target ?? { type: "uncommittedChanges" };
        let target: any;
        if (rawTarget.type === "uncommittedChanges") target = { type: "uncommittedChanges" };
        else if (rawTarget.type === "baseBranch" && typeof rawTarget.branch === "string") {
          const branch = rawTarget.branch.trim();
          if (!branch || branch.length > 200 || branch.startsWith("-") || branch.includes("..") || branch.endsWith(".lock") || branch.endsWith("/") || /[\u0000-\u001f\u007f\s~^:?*\[\\]/.test(branch)) {
            throw new Error("Invalid review branch");
          }
          target = { type: "baseBranch", branch };
        } else if (rawTarget.type === "commit" && typeof rawTarget.sha === "string" && /^[0-9a-f]{4,64}$/i.test(rawTarget.sha.trim())) {
          const title = typeof rawTarget.title === "string" ? Array.from(rawTarget.title.replace(/[\u0000-\u001f\u007f]+/g, " ").trim()).slice(0, 200).join("") : "";
          target = { type: "commit", sha: rawTarget.sha.trim(), ...(title ? { title } : {}) };
        } else if (rawTarget.type === "custom" && typeof rawTarget.instructions === "string") {
          const instructions = Array.from(rawTarget.instructions.replace(/\0/g, "").trim()).slice(0, 4000).join("");
          if (!instructions) throw new Error("Invalid review instructions");
          target = { type: "custom", instructions };
        } else {
          throw new Error("Invalid review target");
        }
        params = { threadId: cleanId, delivery: "inline", target };
      } else if (message.method === "thread/goal/get" || message.method === "thread/goal/clear") {
        const cleanId = typeof params.threadId === "string" ? params.threadId.trim() : "";
        if (!cleanId || cleanId.length > 256 || /[\u0000-\u001f\u007f]/.test(cleanId)) throw new Error("Invalid thread id");
        params = { threadId: cleanId };
      } else if (message.method === "thread/goal/set") {
        const cleanId = typeof params.threadId === "string" ? params.threadId.trim() : "";
        if (!cleanId || cleanId.length > 256 || /[\u0000-\u001f\u007f]/.test(cleanId)) throw new Error("Invalid thread id");
        const allowedStatuses = new Set(["active", "paused", "blocked", "complete"]);
        if (typeof params.objective !== "string") throw new Error("Invalid goal objective");
        const objective = Array.from(params.objective.replace(/\0/g, "").trim()).slice(0, 4000).join("");
        if (!objective) throw new Error("Invalid goal objective");
        const next: any = { threadId: cleanId, origin: "user", objective };
        if (params.status !== undefined && params.status !== null) {
          if (typeof params.status !== "string" || !allowedStatuses.has(params.status)) throw new Error("Invalid goal status");
          next.status = params.status;
        }
        if (params.tokenBudget !== undefined && params.tokenBudget !== null) {
          if (!Number.isSafeInteger(params.tokenBudget) || params.tokenBudget <= 0 || params.tokenBudget > 100_000_000) throw new Error("Invalid token budget");
          next.tokenBudget = params.tokenBudget;
        }
        params = next;
      } else if ((message.method === "turn/start" || message.method === "turn/steer") && Array.isArray(params.input) && !isProxied) {
        const reqCwd = typeof params.cwd === "string" && params.cwd.trim() ? params.cwd : defaultCwd;
        params.input = params.input.map((part: any) => (part?.type === "skill" || part?.type === "mention") ? sanitizeTurnInputPartSecurity(part, reqCwd, false) : part);
      }
      if (isProxied) validateProxiedRpcParams(message.method, params);
      const result = message.method === "host/thread/live"
        ? await readLiveThread(params.threadId)
        : message.method === "host/thread/usage"
          ? await readThreadUsage(params.threadId)
          : message.method === "host/thread/queue"
            ? await queueThreadMessage(params.threadId, params.message)
            : await request(message.method, params);
      if (result && typeof result === "object") {
        if (message.method === "thread/list" && Array.isArray(result.data)) {
          result.data = await sidebarProjects.group(result.data, resolve(codexSessionsRoot, ".."));
        } else if ((message.method === "thread/start" || message.method === "thread/read" || message.method === "thread/fork") && result.thread) {
          [result.thread] = await sidebarProjects.group([result.thread], resolve(codexSessionsRoot, ".."));
        }
        recordThreadPathsFromRpc(result);
        recordReviewDiffsFromRpc(message.method, params, result);
        const rpcThreadId = typeof params?.threadId === "string" ? params.threadId : "";
        const allowParamCwd = !isProxied || PROXIED_CWD_RPC_METHODS.has(message.method);
        const fallbackImgCwd = (rpcThreadId && threadCwds.get(rpcThreadId)) || (allowParamCwd && typeof params?.cwd === "string" && params.cwd.trim()) || defaultCwd;
        recordAllowedImagesFromRpc(result, fallbackImgCwd);
        if (message.method === "mcpServerStatus/list") {
          return { type: "rpc/result", id, result: projectMcpServerStatusResult(result) };
        }
        if (message.method === "skills/list") {
          return { type: "rpc/result", id, result: projectSkillsListResult(result, { isProxied, clearFirst: params.forceReload === true }) };
        }
        if (message.method === "plugin/installed") {
          return { type: "rpc/result", id, result: projectPluginInstalledResult(result) };
        }
        if (message.method === "app/installed") {
          return { type: "rpc/result", id, result: projectAppInstalledResult(result) };
        }
      }
      return { type: "rpc/result", id, result };
    } catch (error) {
      return rpcErrorPayload(id, error);
    }
  }
  if (message?.type === "codex/response") {
    if (!Number.isSafeInteger(message.requestId) || !activeServerRequests.delete(message.requestId)) {
      throw new Error("Invalid or already-answered Codex request id");
    }
    sendRaw({ id: message.requestId, result: message.result });
    return { type: "ack" };
  }
  if (message?.type === "codex/error") {
    if (!Number.isSafeInteger(message.requestId) || !activeServerRequests.delete(message.requestId)) {
      throw new Error("Invalid or already-answered Codex request id");
    }
    sendRaw({ id: message.requestId, error: message.error });
    return { type: "ack" };
  }
  if (message?.type === "ping") return { type: "pong" };
  throw new Error("Unsupported browser bridge message");
}

async function handleClient(client: WebSocket, message: any, isProxied = false) {
  try {
    if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify(await dispatchBrowserMessage(message, { isProxied })));
  } catch (error) {
    if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify(rpcErrorPayload(message?.id, error)));
  }
}

function readRawBody(req: IncomingMessage, maxBytes = 256_000, timeoutMs = 15_000) {
  return new Promise<string>((resolvePromise, reject) => {
    const chunks: Buffer[] = [];
    let bytes = 0;
    let settled = false;
    const finish = (err: Error | null, value = "") => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolvePromise(value);
    };
    const timer = setTimeout(() => {
      req.destroy();
      finish(new Error("Request body timed out"));
    }, timeoutMs);
    req.on("data", (chunk: Buffer | string) => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      bytes += buf.length;
      if (bytes > maxBytes) {
        const err = Object.assign(new Error("Bridge payload too large"), { code: "PAYLOAD_TOO_LARGE" });
        finish(err);
        req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on("error", (err) => finish(err instanceof Error ? err : new Error(String(err))));
    req.on("end", () => finish(null, Buffer.concat(chunks, bytes).toString("utf8")));
  });
}

async function readJsonBody(req: IncomingMessage, maxBytes = 256_000) {
  const raw = await readRawBody(req, maxBytes);
  try { return JSON.parse(raw || "{}"); }
  catch { throw new Error("Invalid JSON payload"); }
}

const LOGIN_WINDOW_MS = 60_000;
const LOGIN_MAX_ATTEMPTS_PER_IP = 10;
const LOGIN_MAX_ATTEMPTS_GLOBAL = 40;
let activePasswordHashes = 0;
const MAX_CONCURRENT_HASHES = 4;
const loginAttemptsByIp = new Map<string, { count: number; resetAt: number }>();
let globalLoginAttempts = { count: 0, resetAt: 0 };

function clientRateKey(req: IncomingMessage) {
  if (process.env.CODEX_WEBUI_TRUST_PROXY === "1") {
    const xff = typeof req.headers["x-forwarded-for"] === "string"
      ? req.headers["x-forwarded-for"].split(",").map(s => s.trim()).filter(Boolean)
      : [];
    if (xff.length) return xff[xff.length - 1];
    const realIp = typeof req.headers["x-real-ip"] === "string" ? req.headers["x-real-ip"].trim() : "";
    if (realIp) return realIp;
  }
  return req.socket.remoteAddress || "unknown";
}

function checkLoginRateLimit(req: IncomingMessage): number {
  const now = Date.now();
  if (now >= globalLoginAttempts.resetAt) globalLoginAttempts = { count: 0, resetAt: now + LOGIN_WINDOW_MS };
  if (globalLoginAttempts.count >= LOGIN_MAX_ATTEMPTS_GLOBAL) {
    return Math.ceil((globalLoginAttempts.resetAt - now) / 1000);
  }
  const key = clientRateKey(req);
  let bucket = loginAttemptsByIp.get(key);
  if (!bucket || now >= bucket.resetAt) {
    bucket = { count: 0, resetAt: now + LOGIN_WINDOW_MS };
    loginAttemptsByIp.delete(key);
    loginAttemptsByIp.set(key, bucket);
    while (loginAttemptsByIp.size > 500) loginAttemptsByIp.delete(loginAttemptsByIp.keys().next().value!);
  }
  if (bucket.count >= LOGIN_MAX_ATTEMPTS_PER_IP) return Math.ceil((bucket.resetAt - now) / 1000);
  return 0;
}

function recordLoginFailure(req: IncomingMessage) {
  const now = Date.now();
  if (now >= globalLoginAttempts.resetAt) globalLoginAttempts = { count: 0, resetAt: now + LOGIN_WINDOW_MS };
  globalLoginAttempts.count += 1;
  const key = clientRateKey(req);
  let bucket = loginAttemptsByIp.get(key);
  if (!bucket || now >= bucket.resetAt) {
    bucket = { count: 0, resetAt: now + LOGIN_WINDOW_MS };
    loginAttemptsByIp.set(key, bucket);
  }
  bucket.count += 1;
}

function isSecureCookieRequest(req: IncomingMessage) {
  if ((req.socket as any).encrypted) return true;
  if (isProxiedRequest(req)) {
    const proto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
    return proto === "https";
  }
  return false;
}

function passwordSetupRequired() {
  return !localhostOnly && !authSecret;
}

function browserPasswordConfigured() {
  return Boolean(environmentPassword || managedPassword || accessToken);
}

function requestMatchesSecret(req: IncomingMessage, submittedPassword: string, expectedSecret: string | null) {
  if (!submittedPassword || !expectedSecret) return false;
  return isRequestAuthorized({
    remoteAddress: req.socket.remoteAddress,
    hostHeader: req.headers.host,
    authorization: `Bearer ${submittedPassword}`,
    accessToken: expectedSecret,
    origin: req.headers.origin,
    fetchSite: req.headers["sec-fetch-site"],
    forwardedFor: req.headers["x-forwarded-for"],
    forwarded: req.headers.forwarded,
    realIp: req.headers["x-real-ip"],
    allowLoopback: false,
  });
}

async function validBrowserPassword(req: IncomingMessage, submittedPassword: string) {
  if (!submittedPassword || submittedPassword.length > 256) return false;
  if (environmentPassword) return requestMatchesSecret(req, submittedPassword, environmentPassword);
  if (managedPassword) {
    if (!requestMatchesSecret(req, submittedPassword, submittedPassword)) return false;
    return await verifyStoredPasswordAsync(submittedPassword, managedPassword);
  }
  return requestMatchesSecret(req, submittedPassword, accessToken);
}

const SECURITY_HEADERS: Record<string, string> = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "same-origin",
  "x-frame-options": "DENY",
};

const APP_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https: http:",
  "font-src 'self' data:",
  "connect-src 'self' ws: wss:",
  "frame-src https: http:",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
].join("; ");

function sendJson(res: ServerResponse, status: number, payload: unknown, extraHeaders: Record<string, string> = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    "content-type": "application/json; charset=utf-8",
    "content-length": String(Buffer.byteLength(body)),
    "cache-control": "no-store",
    ...extraHeaders,
  });
  res.end(res.req?.method === "HEAD" ? undefined : body);
}

function sendAuthError(res: ServerResponse, status: number, error: string, extraHeaders: Record<string, string> = {}) {
  sendJson(res, status, { error }, extraHeaders);
}

function issueBrowserSession(req: IncomingMessage, res: ServerResponse) {
  if (!authSecret) throw new Error("Authentication is not configured");
  const session = createPasswordSession(authSecret);
  sendJson(res, 200, { ok: true }, {
    "set-cookie": passwordSessionCookie(session.token, { secure: isSecureCookieRequest(req) }),
  });
}

function encodeContentDispositionFilename(filename: string) {
  return encodeURIComponent(filename).replace(/[!'()*]/g, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
}

const mime: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon",
  ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".otf": "font/otf",
  ".webp": "image/webp", ".avif": "image/avif", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
};

const COMPRESSIBLE_EXTS = new Set([".js", ".css", ".html", ".json", ".svg"]);
const staticAssetCache = new Map<string, { stamp: string; etag: string; raw: Buffer; gz?: Buffer; br?: Buffer }>();
function loadStaticAsset(file: string) {
  const st = statSync(file);
  const stamp = `${st.ino}:${st.mtimeMs}:${st.size}`;
  const cached = staticAssetCache.get(file);
  if (cached?.stamp === stamp) return cached;
  const raw = readFileSync(file);
  const etag = `"${createHash("sha256").update(raw).digest("hex").slice(0, 20)}"`;
  const entry = { stamp, etag, raw };
  staticAssetCache.set(file, entry);
  if (staticAssetCache.size > 200) staticAssetCache.delete(staticAssetCache.keys().next().value!);
  return entry;
}

function ifNoneMatchMatches(header: string | string[] | undefined, etag: string): boolean {
  if (!header) return false;
  const raw = Array.isArray(header) ? header.join(",") : header;
  const normalize = (value: string) => value.trim().replace(/^W\//i, "");
  const target = normalize(etag);
  return raw.split(",").some(item => {
    const candidate = item.trim();
    return candidate === "*" || normalize(candidate) === target;
  });
}

function sendStaticBuffer(req: IncomingMessage, res: ServerResponse, file: string, cacheControl: string) {
  const ext = extname(file).toLowerCase();
  const contentType = mime[ext] || "application/octet-stream";
  const asset = loadStaticAsset(file);
  const baseHeaders: Record<string, string> = {
    ...SECURITY_HEADERS,
    "content-type": contentType,
    "cache-control": cacheControl,
    etag: asset.etag,
  };
  if (ifNoneMatchMatches(req.headers["if-none-match"], asset.etag)) {
    res.writeHead(304, baseHeaders);
    res.end();
    return;
  }
  const compressible = COMPRESSIBLE_EXTS.has(ext) && asset.raw.length >= 1024;
  if (compressible) {
    const accept = String(req.headers["accept-encoding"] || "");
    baseHeaders.vary = "Accept-Encoding";
    if (acceptsEncoding(accept, "br")) {
      if (!asset.br) {
        asset.br = brotliCompressSync(asset.raw, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 } });
      }
      res.writeHead(200, { ...baseHeaders, "content-encoding": "br", "content-length": String(asset.br.length) });
      res.end(req.method === "HEAD" ? undefined : asset.br);
      return;
    }
    if (acceptsEncoding(accept, "gzip")) {
      if (!asset.gz) asset.gz = gzipSync(asset.raw, { level: 6 });
      res.writeHead(200, { ...baseHeaders, "content-encoding": "gzip", "content-length": String(asset.gz.length) });
      res.end(req.method === "HEAD" ? undefined : asset.gz);
      return;
    }
  }
  res.writeHead(200, { ...baseHeaders, "content-length": String(asset.raw.length) });
  res.end(req.method === "HEAD" ? undefined : asset.raw);
}

const disableTerminal = process.env.CODEX_WEBUI_DISABLE_TERMINAL === "1" || process.env.CODEX_WEBUI_DISABLE_TERMINAL === "true";
const allowedBasePath = (() => {
  const raw = (process.env.CODEX_WEBUI_ALLOWED_BASE_PATH || "").trim();
  if (!raw || raw === "/") return "";
  const clean = "/" + raw.replace(/^\/+|\/+$/g, "");
  if (!/^\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(clean) || clean.split("/").some(seg => seg === "." || seg === "..")) {
    throw new Error(`Invalid CODEX_WEBUI_ALLOWED_BASE_PATH: ${raw}`);
  }
  return clean;
})();
const isProxiedRequest = (req: IncomingMessage) => Boolean(req.headers["x-forwarded-for"] || req.headers.forwarded || req.headers["x-real-ip"]);
const requestBasePath = (req: IncomingMessage) => {
  if (!allowedBasePath) return "";
  const hdr = req.headers["x-webui-base"];
  return typeof hdr === "string" && hdr === allowedBasePath ? allowedBasePath : "";
};
const clientConfig = { home: homeDir, defaultCwd, reviewRoot: reviewRoots[0], projectless };
const currentClientConfig = () => ({ ...clientConfig, ...defaultModelConfig });
const versionedAssets = new Set([
  "/style.css", "/head-init.js", "/app.bundle.js", "/terminal.bundle.js",
  "/lottie.bundle.js", "/katex.bundle.js", "/auth-bootstrap.js", "/i18n.js",
  "/codex-brand.js", "/favicon.svg", "/manifest.webmanifest",
  "/vendor/katex/katex.min.css", "/vendor/xterm/xterm.css",
]);
const assetVersions = new Map<string, { stamp: string; version: string }>();

function assetVersion(path: string) {
  const file = resolvePublicAsset(path, publicDir);
  if (!file) return null;
  const stat = statSync(file);
  const stamp = `${stat.ino}:${stat.mtimeMs}:${stat.size}`;
  const cached = assetVersions.get(path);
  if (cached?.stamp === stamp) return cached.version;
  const version = createHash("sha256").update(loadStaticAsset(file).raw).digest("hex").slice(0, 20);
  assetVersions.set(path, { stamp, version });
  return version;
}

function acceptsEncoding(header: string, encoding: string) {
  const target = encoding.toLowerCase();
  for (const part of String(header || "").split(",")) {
    const [rawName, ...params] = part.trim().split(";");
    if (rawName?.trim().toLowerCase() !== target) continue;
    let q = 1;
    for (const p of params) {
      const m = p.trim().match(/^q=([0-9.]+)$/i);
      if (m) { q = Number(m[1]); break; }
    }
    return Number.isFinite(q) && q > 0;
  }
  return false;
}

function sendShell(req: IncomingMessage, res: ServerResponse, authenticated: boolean, reqBase = "", terminalDisabled = false) {
  const file = resolvePublicAsset("/", publicDir);
  if (!file) {
    res.writeHead(404, { ...SECURITY_HEADERS, "content-type": "text/plain; charset=utf-8" });
    res.end("Not found");
    return;
  }
  const baseMeta = reqBase ? `<meta name="webui-base" content="${reqBase}">` : "";
  const noTermMeta = terminalDisabled ? '<meta name="webui-no-terminal" content="1">' : "";
  const chunkMeta = authenticated ? [
    ["webui-terminal-src", "/terminal.bundle.js"],
    ["webui-lottie-src", "/lottie.bundle.js"],
    ["webui-katex-src", "/katex.bundle.js"],
    ["webui-katex-css", "/vendor/katex/katex.min.css"],
    ["webui-xterm-css", "/vendor/xterm/xterm.css"],
  ].map(([name, path]) => {
    const version = assetVersion(path);
    const target = `${reqBase}${path}${version ? `?v=${version}` : ""}`;
    return `<meta name="${name}" content="${target}">`;
  }).join("") : "";
  const startup = (authenticated
    ? `<meta name="webui-config" content="${encodeURIComponent(JSON.stringify(currentClientConfig()))}">`
    : passwordSetupRequired() ? '<meta name="webui-setup">' : "") + baseMeta + noTermMeta + chunkMeta;
  const styles = "";
  const html = loadStaticAsset(file).raw.toString("utf8")
    .replace("__ENTRY__", authenticated ? "/app.bundle.js" : "/auth-bootstrap.js")
    .replace("__STYLES__", styles)
    .replace(/(href|src)="(\/[^"]+)"/g, (_tag, attr, path) => {
      const version = versionedAssets.has(path) && assetVersion(path);
      const target = `${reqBase}${path}`;
      return version ? `${attr}="${target}?v=${version}"` : `${attr}="${target}"`;
    })
    .replace("__STARTUP__", startup);
  const raw = Buffer.from(html, "utf8");
  const accept = String(req.headers["accept-encoding"] || "");
  const headers: Record<string, string> = {
    ...SECURITY_HEADERS,
    "content-type": mime[".html"],
    "cache-control": "private, no-store",
    "content-security-policy": APP_CSP,
    vary: "Accept-Encoding",
  };
  if (acceptsEncoding(accept, "br") && raw.length >= 1024) {
    const br = brotliCompressSync(raw, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 } });
    res.writeHead(200, { ...headers, "content-encoding": "br", "content-length": String(br.length) });
    res.end(req.method === "HEAD" ? undefined : br);
    return;
  }
  if (acceptsEncoding(accept, "gzip") && raw.length >= 1024) {
    const gz = gzipSync(raw, { level: 6 });
    res.writeHead(200, { ...headers, "content-encoding": "gzip", "content-length": String(gz.length) });
    res.end(req.method === "HEAD" ? undefined : gz);
    return;
  }
  res.writeHead(200, { ...headers, "content-length": String(raw.length) });
  res.end(req.method === "HEAD" ? undefined : raw);
}

const server = createServer(async (req, res) => {
  let url: URL;
  try { url = new URL(req.url || "/", "http://localhost"); }
  catch {
    sendJson(res, 400, { error: "Invalid request URL" });
    return;
  }
  let decodedPathname = url.pathname;
  try { decodedPathname = decodeURIComponent(url.pathname); } catch {}
  const appRoute = (req.method === "GET" || req.method === "HEAD") && (decodedPathname === "/" || /^\/settings(?:\/[^/]+)?\/?$/.test(decodedPathname));
  const authenticated = isAuthorizedHttpRequest(req, authSecret);
  if (appRoute || decodedPathname === "/" || decodedPathname === "/index.html") {
    sendShell(req, res, authenticated, requestBasePath(req), disableTerminal || isProxiedRequest(req));
    return;
  }
  const loginAssets = new Set(["/style.css", "/favicon.svg", "/manifest.webmanifest", "/assets/codex-app-icon-128.png", "/head-init.js", "/auth-bootstrap.js", "/i18n.js", "/codex-brand.js"]);
  const isReadMethod = req.method === "GET" || req.method === "HEAD";
  if (url.pathname === "/api/auth/status") {
    if (!isReadMethod) { sendAuthError(res, 405, "Method not allowed", { allow: "GET, HEAD" }); return; }
    sendJson(res, 200, {
      setupRequired: passwordSetupRequired() && !authenticated,
      passwordRequired: browserPasswordConfigured(),
      authenticated,
    });
    return;
  }
  if (url.pathname === "/api/auth/logout") {
    if (req.method !== "POST") { sendAuthError(res, 405, "Method not allowed", { allow: "POST" }); return; }
    const fetchSite = typeof req.headers["sec-fetch-site"] === "string" ? req.headers["sec-fetch-site"].toLowerCase() : "";
    const origin = typeof req.headers.origin === "string" ? req.headers.origin : "";
    const hostHeader = typeof req.headers.host === "string" ? req.headers.host : "";
    let sameOrigin = fetchSite !== "cross-site";
    if (sameOrigin && origin && hostHeader) {
      try { sameOrigin = new URL(origin).host.toLowerCase() === hostHeader.toLowerCase(); } catch { sameOrigin = false; }
    }
    if (!sameOrigin) { sendAuthError(res, 403, "Cross-origin logout request was rejected"); return; }
    sendJson(res, 200, { ok: true }, { "set-cookie": clearPasswordSessionCookie({ secure: isSecureCookieRequest(req) }) });
    return;
  }
  if (url.pathname === "/api/auth/setup") {
    if (req.method !== "POST") {
      sendAuthError(res, 405, "Method not allowed", { allow: "POST" });
      return;
    }
    const retryAfter = checkLoginRateLimit(req);
    if (retryAfter > 0) {
      sendAuthError(res, 429, "Too many attempts", { "retry-after": String(retryAfter) });
      return;
    }
    let payload: any;
    try { payload = await readJsonBody(req, 4096); }
    catch (error: any) {
      sendAuthError(res, error?.code === "PAYLOAD_TOO_LARGE" ? 413 : 400, error instanceof Error ? error.message : "Invalid setup request", error?.code === "PAYLOAD_TOO_LARGE" ? { connection: "close" } : {});
      return;
    }
    const submittedPassword = typeof payload?.password === "string" ? payload.password : "";
    if (submittedPassword.length < 12 || submittedPassword.length > 256) {
      sendAuthError(res, 400, "Password must be between 12 and 256 characters");
      return;
    }
    if (!requestMatchesSecret(req, submittedPassword, submittedPassword)) {
      sendAuthError(res, 403, "Password setup request was rejected");
      return;
    }
    if (!passwordSetupRequired() || passwordSetupInProgress) {
      sendAuthError(res, 409, "Password setup is no longer available");
      return;
    }
    passwordSetupInProgress = true;
    try {
      const credential = await createStoredPasswordAsync(submittedPassword) as StoredPassword;
      saveStoredPassword(managedPasswordPath, credential);
      managedPassword = credential;
      authSecret = storedPasswordSessionSecret(credential);
      issueBrowserSession(req, res);
    } catch (error: any) {
      if (error?.code === "EEXIST") {
        try {
          managedPassword = loadStoredPassword(managedPasswordPath);
          authSecret = storedPasswordSessionSecret(managedPassword);
        } catch { /* Keep the original exclusive-create failure as the response. */ }
        sendAuthError(res, 409, "Password setup is no longer available");
      } else {
        console.error("[codex-webui] password setup failed", error);
        sendAuthError(res, 500, "Unable to save the password");
      }
    } finally {
      passwordSetupInProgress = false;
    }
    return;
  }
  if (url.pathname === "/api/auth/login") {
    if (req.method !== "POST") {
      sendAuthError(res, 405, "Method not allowed", { allow: "POST" });
      return;
    }
    const retryAfter = checkLoginRateLimit(req);
    if (retryAfter > 0) {
      sendAuthError(res, 429, "Too many attempts", { "retry-after": String(retryAfter) });
      return;
    }
    if (activePasswordHashes >= MAX_CONCURRENT_HASHES) {
      sendAuthError(res, 429, "Too many attempts", { "retry-after": "1" });
      return;
    }
    let payload: any;
    try { payload = await readJsonBody(req, 4096); }
    catch {
      recordLoginFailure(req);
      sendAuthError(res, 401, "Incorrect password");
      return;
    }
    const submittedPassword = typeof payload?.password === "string" ? payload.password : "";
    activePasswordHashes += 1;
    let ok = false;
    try {
      ok = await validBrowserPassword(req, submittedPassword);
    } finally {
      activePasswordHashes -= 1;
    }
    if (!ok) {
      recordLoginFailure(req);
      sendAuthError(res, 401, "Incorrect password");
      return;
    }
    issueBrowserSession(req, res);
    return;
  }
  if (!authenticated && !loginAssets.has(url.pathname)) {
    unauthorizedResponse(res);
    return;
  }
  if (url.pathname === "/api/events") {
    if (req.method !== "GET") {
      sendJson(res, 405, { error: "Method not allowed" }, { allow: "GET" });
      return;
    }
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    res.flushHeaders?.();
    res.write("retry: 1000\n\n");
    sseClients.add(res);
    res.write(`data: ${JSON.stringify({ type: "bridge/status", status: connected ? "connected" : "connecting" })}\n\n`);
    const cleanup = () => sseClients.delete(res);
    res.on("close", cleanup);
    res.on("error", cleanup);
    return;
  }
  if (url.pathname === "/api/rpc" || url.pathname === "/api/codex/respond") {
    if (req.method !== "POST") {
      sendJson(res, 405, { error: "Method not allowed" }, { allow: "POST" });
      return;
    }
    try {
      const payload = await readJsonBody(req);
      const message = url.pathname === "/api/rpc"
        ? { type: "rpc", id: payload.id, method: payload.method, params: payload.params || {} }
        : { type: payload.error ? "codex/error" : "codex/response", requestId: payload.requestId, result: payload.result, error: payload.error };
      const reply = await dispatchBrowserMessage(message, { isProxied: isProxiedRequest(req) });
      sendJson(res, 200, reply);
    } catch (error: any) {
      const status = error?.code === "PAYLOAD_TOO_LARGE" ? 413 : 400;
      sendJson(res, status, { error: error instanceof Error ? error.message : String(error) }, status === 413 ? { connection: "close" } : {});
    }
    return;
  }
  if (url.pathname === "/api/health") {
    if (!isReadMethod) { sendJson(res, 405, { error: "Method not allowed" }, { allow: "GET, HEAD" }); return; }
    sendJson(res, 200, { ok: true, codex: connected, version: "0.2.0" });
    return;
  }
  if (url.pathname === "/api/config") {
    if (!isReadMethod) { sendJson(res, 405, { error: "Method not allowed" }, { allow: "GET, HEAD" }); return; }
    if (url.searchParams.get("refresh") === "1" && connected) await refreshDefaultModelConfig(true);
    sendJson(res, 200, currentClientConfig());
    return;
  }
  if (url.pathname === "/api/workspace/context") {
    if (!isReadMethod) { sendJson(res, 405, { error: "Method not allowed" }, { allow: "GET, HEAD" }); return; }
    try {
      const allowedWsRoots = isProxiedRequest(req) ? proxiedWorkspaceRoots : workspaceRoots;
      const context = await readWorkspaceContextAsync(url.searchParams.get("cwd") || defaultCwd, allowedWsRoots, { allowTempRoots: tempAllowRoots });
      sendJson(res, 200, context);
    } catch (error) {
      sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) });
    }
    return;
  }
  if (url.pathname === "/api/threads/search") {
    if (req.method !== "GET") { sendJson(res, 405, { error: "Method not allowed" }, { allow: "GET" }); return; }
    const abortController = new AbortController();
    const onClose = () => { if (!res.writableEnded) abortController.abort(); };
    res.on("close", onClose);
    try {
      const q = Array.from(url.searchParams.get("q") || "").slice(0, 120).join("");
      const data = await searchThreadRollouts(q, abortController.signal);
      if (!res.writableEnded && !res.destroyed && !abortController.signal.aborted) sendJson(res, 200, data);
    } catch (error: any) {
      if (!res.writableEnded && !res.destroyed && !abortController.signal.aborted) {
        const status = error?.code === "SEARCH_BUSY" ? 429 : 500;
        sendJson(res, status, { error: error instanceof Error ? error.message : String(error) });
      }
    } finally {
      res.off("close", onClose);
    }
    return;
  }
  if (url.pathname === "/api/files/search") {
    if (!isReadMethod) { sendJson(res, 405, { error: "Method not allowed" }, { allow: "GET, HEAD" }); return; }
    if (activeFileSearches >= MAX_CONCURRENT_FILE_SEARCHES) {
      sendJson(res, 429, { error: "Search busy, try again" });
      return;
    }
    activeFileSearches += 1;
    let clientClosed = false;
    const onClose = () => { clientClosed = true; };
    res.on("close", onClose);
    try {
      const cwd = url.searchParams.get("cwd") || defaultCwd;
      const query = (url.searchParams.get("query") || "").slice(0, 256);
      const includeEmpty = url.searchParams.get("includeEmpty") === "1";
      const allowedWsRoots = isProxiedRequest(req) ? proxiedWorkspaceRoots : workspaceRoots;
      const limit = 30;
      const { workspace, canonicalAllowTempRoots } = resolveSafeSearchWorkspace(cwd, { allowedRoots: allowedWsRoots, allowTempRoots: tempAllowRoots });
      const items = await searchWorkspaceFiles(workspace, query, { allowedRoots: allowedWsRoots, allowTempRoots: tempAllowRoots, limit, includeEmpty });
      const trimmed = query.trim();
      if (trimmed && items.length < limit && connected && !clientClosed && !res.writableEnded && !res.destroyed) {
        try {
          const cancelToken = `fz-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
          const fz: any = await request("fuzzyFileSearch", { query: trimmed, roots: [workspace], cancellationToken: cancelToken }, 2500).catch(() => null);
          const caseInsensitive = process.platform === "win32";
          const seen = new Set(items.map((item: any) => caseInsensitive ? item.path.toLowerCase() : item.path));
          for (const entry of Array.isArray(fz?.files) ? fz.files : []) {
            if (items.length >= limit || clientClosed) break;
            if (typeof entry?.root === "string" && entry.root.trim()) {
              let entryRoot: string;
              try { entryRoot = realPath(entry.root); } catch { continue; }
              if (!isInsideRootKey(entryRoot, workspace) || !isInsideRootKey(workspace, entryRoot)) continue;
            }
            const rawRel = typeof entry?.path === "string" ? entry.path : "";
            const isDir = entry?.match_type === "directory";
            if (!isSafeSearchRelativePath(rawRel, { isDirectory: isDir })) continue;
            const rel = rawRel.replace(/\\/g, "/");
            const full = resolve(workspace, rel);
            if (!isInsideRootKey(full, workspace)) continue;
            let meta;
            try { meta = lstatSync(full); } catch { continue; }
            if (meta.isSymbolicLink()) continue;
            let canon: string;
            try { canon = realPath(full); } catch { continue; }
            if (!isInsideRootKey(canon, workspace) || isSensitivePath(canon, { canonicalAllowTempRoots })) continue;
            const key = caseInsensitive ? rel.toLowerCase() : rel;
            if (seen.has(key)) continue;
            seen.add(key);
            items.push({ path: rel, kind: isDir ? "folder" : "file" });
          }
        } catch { /* Fallback to filesystem scan results. */ }
      }
      if (!clientClosed && !res.writableEnded && !res.destroyed) sendJson(res, 200, { cwd, query, items });
    } catch (error) {
      if (!clientClosed && !res.writableEnded && !res.destroyed) sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) });
    } finally {
      res.off("close", onClose);
      activeFileSearches = Math.max(0, activeFileSearches - 1);
    }
    return;
  }
  if (url.pathname === "/api/files/upload") {
    const reply = (status: number, payload: object, extra: Record<string, string> = {}) => {
      sendJson(res, status, payload, { allow: "POST, DELETE", ...extra });
    };
    if (req.method === "DELETE") {
      try {
        const target = url.searchParams.get("path") || "";
        if (!target || !isAbsolute(target) || isWindowsUnsafePath(target) || target.includes("\0")) return reply(400, { error: "Invalid attachment path" });
        let rootStat;
        try { rootStat = await lstat(uploadRoot); } catch { return reply(200, { removed: false }); }
        if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) return reply(403, { error: "Upload directory is unavailable" });
        if (process.platform !== "win32" && typeof process.getuid === "function" && rootStat.uid !== process.getuid()) {
          return reply(403, { error: "Upload directory owner mismatch" });
        }
        const rawUploadRoot = resolve(uploadRoot);
        const canonUploadRoot = realPath(rawUploadRoot);
        const lexicalTarget = resolve(target);
        const samePath = (a: string, b: string) => process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
        const lexicallyInsideRaw = isInsideCanonicalRoot(lexicalTarget, rawUploadRoot) && !samePath(lexicalTarget, rawUploadRoot);
        const lexicallyInsideCanon = isInsideCanonicalRoot(lexicalTarget, canonUploadRoot) && !samePath(lexicalTarget, canonUploadRoot);
        if (!lexicallyInsideRaw && !lexicallyInsideCanon) {
          return reply(403, { error: "Path outside upload directory" });
        }
        let targetStat;
        try { targetStat = await lstat(lexicalTarget); } catch { return reply(200, { removed: false }); }
        if (targetStat.isSymbolicLink() || !targetStat.isFile()) return reply(403, { error: "Invalid attachment target" });
        const canonTarget = realPath(lexicalTarget);
        if (!isInsideCanonicalRoot(canonTarget, canonUploadRoot) || samePath(canonTarget, canonUploadRoot)) {
          return reply(403, { error: "Path outside upload directory" });
        }
        const parentDir = resolve(canonTarget, "..");
        const grandParent = resolve(parentDir, "..");
        if (samePath(grandParent, canonUploadRoot) && basename(parentDir).startsWith("attachment-")) {
          const pStat = await lstat(parentDir);
          if (pStat.isSymbolicLink() || !pStat.isDirectory()) return reply(403, { error: "Invalid attachment directory" });
          await rm(parentDir, { recursive: true, force: true });
          return reply(200, { removed: true });
        }
        await rm(canonTarget, { force: true });
        return reply(200, { removed: true });
      } catch {
        return reply(500, { error: "Could not remove attachment" });
      }
    }
    if (req.method !== "POST") return reply(405, { error: "Method not allowed" });
    const ct = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
    if (ct !== "application/octet-stream") {
      return reply(415, { error: "Expected a binary file upload" });
    }
    const maxBytes = 25 * 1024 * 1024;
    const rawName = basename((url.searchParams.get("name") || "").replaceAll("\\", "/"));
    if (/[\u0000-\u001f\u007f]/.test(rawName) || !isSafeUploadFilename(rawName)) {
      return reply(400, { error: "Invalid file name" });
    }
    const hasContentLength = req.headers["content-length"] !== undefined;
    const declaredLength = hasContentLength ? Math.max(0, Number(req.headers["content-length"]) || 0) : 0;
    if (declaredLength > maxBytes) {
      req.destroy();
      return reply(413, { error: "Files must be 25 MB or smaller" }, { connection: "close" });
    }
    const reserve = hasContentLength ? declaredLength : (4 * 1024 * 1024);
    let reserved = reserve;
    inFlightUploadBytes += reserved;
    let currentUploadBytes = 0;
    let directory: string | undefined;
    let filePath: string | undefined;
    let writeStream: ReturnType<typeof createWriteStream> | undefined;
    const timer = setTimeout(() => { req.destroy(new Error("Upload timed out")); }, UPLOAD_TIMEOUT_MS);
    try {
      currentUploadBytes = await pruneUploadDirAsync(inFlightUploadBytes);
      if (currentUploadBytes + inFlightUploadBytes > UPLOAD_DIR_MAX_BYTES) {
        req.destroy();
        return reply(507, { error: "Upload storage limit reached" }, { connection: "close" });
      }
      await mkdir(uploadRoot, { recursive: true, mode: 0o700 });
      const rootStat = await lstat(uploadRoot);
      if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) throw new Error("Upload directory is unavailable");
      if (process.platform !== "win32" && typeof process.getuid === "function" && rootStat.uid !== process.getuid()) {
        throw new Error("Upload directory owner mismatch");
      }
      const canonRoot = realPath(resolve(uploadRoot));
      directory = await mkdtemp(join(canonRoot, "attachment-"));
      filePath = join(directory, rawName);
      writeStream = createWriteStream(filePath, { flags: "wx", mode: 0o600 });
      let size = 0;
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += buf.length;
        if (size > maxBytes) {
          writeStream.destroy();
          req.destroy();
          await rm(directory, { recursive: true, force: true }).catch(() => {});
          return reply(413, { error: "Files must be 25 MB or smaller" }, { connection: "close" });
        }
        if (size > reserved) {
          const delta = size - reserved;
          if (currentUploadBytes + inFlightUploadBytes + delta > UPLOAD_DIR_MAX_BYTES) {
            writeStream.destroy();
            req.destroy();
            await rm(directory, { recursive: true, force: true }).catch(() => {});
            return reply(507, { error: "Upload storage limit reached" }, { connection: "close" });
          }
          reserved += delta;
          inFlightUploadBytes += delta;
        }
        if (!writeStream.write(buf)) {
          await new Promise<void>((resDrain, rejDrain) => {
            writeStream!.once("drain", resDrain);
            writeStream!.once("error", rejDrain);
          });
        }
      }
      await new Promise<void>((resEnd, rejEnd) => {
        writeStream!.end((err?: Error | null) => err ? rejEnd(err) : resEnd());
      });
      if (!req.complete || req.aborted || (hasContentLength && size !== declaredLength)) {
        await rm(directory, { recursive: true, force: true }).catch(() => {});
        reply(400, { error: "Upload aborted before completion" });
        return;
      }
      reply(201, { path: filePath });
    } catch {
      writeStream?.destroy();
      if (directory) await rm(directory, { recursive: true, force: true }).catch(() => {});
      reply(500, { error: "Could not save the attachment" });
    } finally {
      clearTimeout(timer);
      inFlightUploadBytes = Math.max(0, inFlightUploadBytes - reserved);
    }
    return;
  }
  if (url.pathname === "/api/files/download") {
    if (req.method !== "GET") {
      sendJson(res, 405, { error: "Method not allowed" }, { allow: "GET" });
      return;
    }
    try {
      const file = resolveLocalFile(url.searchParams.get("path"), {
        cwd: url.searchParams.get("cwd") || defaultCwd,
        home: homeDir,
        allowedRoots: isProxiedRequest(req) ? proxiedFileRoots : fileRoots,
        allowTempRoots: tempAllowRoots,
      });
      const safeAsciiName = file.filename.replace(/[^\x20-\x7e]|["\\]/g, "_").trim() || "download";
      const rangeHeader = typeof req.headers.range === "string" ? req.headers.range : "";
      const rangeMatch = rangeHeader.match(/^bytes=(\d*)-(\d*)$/);
      if (rangeMatch) {
        if (file.size === 0) {
          res.writeHead(416, {
            ...SECURITY_HEADERS,
            "content-range": "bytes */0",
            "cache-control": "no-store",
            "cross-origin-resource-policy": "same-origin",
          });
          res.end();
          return;
        }
        const start = rangeMatch[1] ? Number(rangeMatch[1]) : Math.max(0, file.size - Number(rangeMatch[2] || 0));
        const end = rangeMatch[1] && rangeMatch[2] ? Math.min(file.size - 1, Number(rangeMatch[2])) : file.size - 1;
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start > end || start >= file.size) {
          res.writeHead(416, {
            ...SECURITY_HEADERS,
            "content-range": `bytes */${file.size}`,
            "cache-control": "no-store",
            "cross-origin-resource-policy": "same-origin",
          });
          res.end();
          return;
        }
        res.writeHead(206, {
          ...SECURITY_HEADERS,
          "accept-ranges": "bytes",
          "content-type": "application/octet-stream",
          "content-range": `bytes ${start}-${end}/${file.size}`,
          "content-length": String(end - start + 1),
          "content-disposition": `attachment; filename="${safeAsciiName}"; filename*=UTF-8''${encodeContentDispositionFilename(file.filename)}`,
          "cache-control": "no-store",
          "cross-origin-resource-policy": "same-origin",
        });
        const stream = createReadStream(file.path, { start, end });
        const stopStream = () => stream.destroy();
        stream.on("error", () => res.destroy());
        req.on("aborted", stopStream);
        res.on("close", stopStream);
        stream.pipe(res);
        return;
      }
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        "accept-ranges": "bytes",
        "content-type": "application/octet-stream",
        "content-length": String(file.size),
        "content-disposition": `attachment; filename="${safeAsciiName}"; filename*=UTF-8''${encodeContentDispositionFilename(file.filename)}`,
        "cache-control": "no-store",
        "cross-origin-resource-policy": "same-origin",
      });
      const stream = createReadStream(file.path);
      const stopStream = () => stream.destroy();
      stream.on("error", () => res.destroy());
      req.on("aborted", stopStream);
      res.on("close", stopStream);
      stream.pipe(res);
    } catch {
      sendJson(res, 404, { error: "File unavailable" });
    }
    return;
  }
  if (url.pathname === "/api/images/local") {
    if (req.method !== "GET") {
      sendJson(res, 405, { error: "Method not allowed" }, { allow: "GET" });
      return;
    }
    try {
      const rawImgPath = url.searchParams.get("path");
      const reqCwd = url.searchParams.get("cwd") || defaultCwd;
      const proxied = isProxiedRequest(req);
      const image = resolveLocalImage(rawImgPath, {
        cwd: reqCwd,
        home: homeDir,
        allowedRoots: proxied ? proxiedImageRoots : imageRoots,
        allowedExactPaths: proxied ? allowedCodexImagePaths : null,
        allowTempRoots: tempAllowRoots,
      });
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        "content-type": image.contentType,
        "content-length": String(image.size),
        "content-disposition": `inline; filename*=UTF-8''${encodeContentDispositionFilename(image.filename)}`,
        "cache-control": "private, max-age=60",
        "cross-origin-resource-policy": "same-origin",
      });
      const stream = createReadStream(image.path);
      const stopStream = () => stream.destroy();
      stream.on("error", () => res.destroy());
      req.on("aborted", stopStream);
      res.on("close", stopStream);
      stream.pipe(res);
    } catch {
      sendJson(res, 404, { error: "Image unavailable" });
    }
    return;
  }
  if (url.pathname === "/api/account" || url.pathname === "/api/account/avatar") {
    if (!isReadMethod) { sendJson(res, 405, { error: "Method not allowed" }, { allow: "GET, HEAD" }); return; }
    const proxied = isProxiedRequest(req);
    if (proxied || !isLocalAccountRequest(req.socket.remoteAddress, req.headers.host, req.headers["sec-fetch-site"] as string | undefined)) {
      sendJson(res, 403, { error: "Account identity is available only on localhost" });
      return;
    }
    try {
      const wantRefresh = url.searchParams.get("refresh") === "1" && (Date.now() - lastAccountRefreshAt > 5000);
      if (wantRefresh) lastAccountRefreshAt = Date.now();
      const account = await accountLoader.get(wantRefresh);
      if (url.pathname === "/api/account") {
        sendJson(res, 200, toPublicAccountIdentity(account));
        return;
      }
      if (!account.imageUrl) {
        sendJson(res, 404, { error: "No profile avatar" });
        return;
      }
      const avatar = await fetchProfileAvatar(account.imageUrl);
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        "content-type": avatar.contentType,
        "content-length": String(avatar.body.byteLength),
        "cache-control": "private, max-age=300",
      });
      res.end(avatar.body);
    } catch (error) {
      console.warn("[codex-webui] account request failed:", error instanceof Error ? error.message : String(error));
      if (url.pathname === "/api/account/avatar") {
        sendJson(res, 502, { error: "Profile avatar unavailable" });
        return;
      }
      sendJson(res, 200, toPublicAccountIdentity(await resolveAccountIdentity({ account: null, requiresOpenaiAuth: true })));
    }
    return;
  }
  if (url.pathname === "/api/folders") {
    if (!isReadMethod) { sendJson(res, 405, { error: "Method not allowed" }, { allow: "GET, HEAD" }); return; }
    try {
      const allowedWsRoots = isProxiedRequest(req) ? proxiedWorkspaceRoots : workspaceRoots;
      const workspaceRoot = url.searchParams.get("workspaceRoot");
      const fallbackBrowse = isProxiedRequest(req) ? defaultCwd : "~";
      const roots = workspaceRoot ? [resolveBrowsePath(workspaceRoot, allowedWsRoots, homeDir, { allowTempRoots: tempAllowRoots })] : allowedWsRoots;
      const path = resolveBrowsePath(url.searchParams.get("path") || workspaceRoot || fallbackBrowse, roots, homeDir, { allowTempRoots: tempAllowRoots });
      if (!isDirectory(path)) throw new Error("Directory not found");
      const listing = listFolders(path, roots, { includeFiles: Boolean(workspaceRoot), allowTempRoots: tempAllowRoots });
      sendJson(res, 200, listing);
    } catch (error) {
      sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) });
    }
    return;
  }
  if (url.pathname === "/api/review/patch") {
    if (req.method !== "POST") {
      sendJson(res, 405, { error: "Method not allowed" }, { allow: "POST" });
      return;
    }
    let body = "";
    try {
      body = await readRawBody(req, 2_000_000, 15_000);
    } catch (error: any) {
      const status = error?.code === "PAYLOAD_TOO_LARGE" ? 413 : 400;
      sendJson(res, status, { error: status === 413 ? "Review patch payload too large" : "Invalid review patch request" }, status === 413 ? { connection: "close" } : {});
      return;
    }
    let requestPayload: ReturnType<typeof parseReviewPatchRequest> | null = null;
    let operationStarted = false;
    let success = false;
    try {
      const payload = JSON.parse(body || "{}");
      requestPayload = parseReviewPatchRequest(payload);
      const stored = reviewDiffs.begin(requestPayload.threadId, requestPayload.turnId, requestPayload.action);
      operationStarted = true;
      const threadResult = await request("thread/read", { threadId: requestPayload.threadId, includeTurns: false });
      const cwd = threadResult?.thread?.cwd;
      if (typeof cwd !== "string" || !cwd) throw new Error("Thread working directory is unavailable");
      const result = await applyReviewPatch({ cwd, diff: stored.diff, action: requestPayload.action }, reviewRoots, { allowTempRoots: tempAllowRoots });
      success = true;
      sendJson(res, 200, result);
    } catch (error) {
      sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) });
    } finally {
      if (operationStarted && requestPayload) reviewDiffs.finish(requestPayload.threadId, requestPayload.turnId, requestPayload.action, success);
    }
    return;
  }
  if (url.pathname.startsWith("/vendor/katex/")) {
    if (!isReadMethod) { sendJson(res, 405, { error: "Method not allowed" }, { allow: "GET, HEAD" }); return; }
    let relative;
    try { relative = decodeURIComponent(url.pathname.slice("/vendor/katex/".length)); }
    catch { res.writeHead(404, { ...SECURITY_HEADERS, "content-type": "text/plain; charset=utf-8" }); res.end("Not found"); return; }
    const katexDir = resolve(appRoot, "node_modules/katex/dist");
    const file = resolveSafeRegularFile(katexDir, relative);
    if (!file) {
      res.writeHead(404, { ...SECURITY_HEADERS, "content-type": "text/plain; charset=utf-8" }); res.end("Not found"); return;
    }
    sendStaticBuffer(req, res, file, "private, max-age=86400");
    return;
  }
  if (url.pathname === "/vendor/xterm/xterm.css") {
    if (!isReadMethod) { sendJson(res, 405, { error: "Method not allowed" }, { allow: "GET, HEAD" }); return; }
    const xtermDir = resolve(appRoot, "node_modules/@xterm/xterm/css");
    const file = resolveSafeRegularFile(xtermDir, "xterm.css");
    if (!file) {
      res.writeHead(404, { ...SECURITY_HEADERS, "content-type": "text/plain; charset=utf-8" }); res.end("Not found"); return;
    }
    sendStaticBuffer(req, res, file, "private, max-age=86400");
    return;
  }
  if (!isReadMethod) { sendJson(res, 405, { error: "Method not allowed" }, { allow: "GET, HEAD" }); return; }
  const file = resolvePublicAsset(url.pathname, publicDir);
  if (!file) {
    res.writeHead(404, { ...SECURITY_HEADERS, "content-type": "text/plain; charset=utf-8" }); res.end("Not found"); return;
  }
  const version = url.searchParams.get("v");
  const immutable = version && versionedAssets.has(url.pathname) && version === assetVersion(url.pathname);
  sendStaticBuffer(req, res, file, immutable ? "private, max-age=31536000, immutable" : "private, no-cache");
});

const sseKeepalive = setInterval(() => {
  for (const client of sseClients) {
    if (client.writableEnded || client.destroyed) { sseClients.delete(client); continue; }
    if (client.writableLength > MAX_WS_BUFFERED_BYTES) { try { client.destroy(); } catch {} sseClients.delete(client); continue; }
    try { client.write(": keepalive\n\n"); } catch { try { client.destroy(); } catch {} sseClients.delete(client); }
  }
}, 25_000);
sseKeepalive.unref();

const wss = new WebSocketServer({ noServer: true, maxPayload: 512_000 });
const terminalWss = new WebSocketServer({ noServer: true, maxPayload: 1_000_000 });
const wsAlive = new WeakMap<WebSocket, boolean>();
const wsHeartbeat = setInterval(() => {
  for (const set of [wss.clients, terminalWss.clients]) {
    for (const client of set) {
      if (wsAlive.get(client) === false) { client.terminate(); continue; }
      wsAlive.set(client, false);
      try { client.ping(); } catch { client.terminate(); }
    }
  }
}, 30_000);
wsHeartbeat.unref();
server.on("upgrade", (req, socket, head) => {
  let pathname = "";
  try { pathname = decodeURIComponent(new URL(req.url || "/", "http://localhost").pathname); }
  catch { socket.destroy(); return; }
  if (pathname !== "/ws" && pathname !== "/terminal") {
    const body = JSON.stringify({ error: "Not found" });
    socket.end([
      "HTTP/1.1 404 Not Found",
      "Connection: close",
      "Content-Type: application/json; charset=utf-8",
      `Content-Length: ${Buffer.byteLength(body)}`,
      "X-Content-Type-Options: nosniff",
      "",
      body,
    ].join("\r\n"));
    return;
  }
  if (!isAuthorizedHttpRequest(req, authSecret)) {
    const body = JSON.stringify({ error: "Authentication required" });
    socket.end([
      "HTTP/1.1 401 Unauthorized",
      "Connection: close",
      'WWW-Authenticate: Basic realm="Codex WebUI", charset="UTF-8"',
      "Content-Type: application/json; charset=utf-8",
      `Content-Length: ${Buffer.byteLength(body)}`,
      "X-Content-Type-Options: nosniff",
      "",
      body,
    ].join("\r\n"));
    return;
  }
  if (pathname === "/terminal" && (disableTerminal || isProxiedRequest(req))) {
    const body = JSON.stringify({ error: "Terminal disabled for remote access" });
    socket.end([
      "HTTP/1.1 403 Forbidden",
      "Connection: close",
      "Content-Type: application/json; charset=utf-8",
      `Content-Length: ${Buffer.byteLength(body)}`,
      "X-Content-Type-Options: nosniff",
      "",
      body,
    ].join("\r\n"));
    return;
  }
  const target = pathname === "/terminal" ? terminalWss : wss;
  target.handleUpgrade(req, socket, head, client => target.emit("connection", client, req));
});
wss.on("connection", (client, req) => {
  const proxied = isProxiedRequest(req);
  clients.add(client);
  wsAlive.set(client, true);
  client.on("pong", () => wsAlive.set(client, true));
  client.on("error", () => { clients.delete(client); client.terminate(); });
  client.send(JSON.stringify({ type: "bridge/status", status: connected ? "connected" : "connecting" }));
  client.on("message", (raw) => {
    try { handleClient(client, JSON.parse(String(raw)), proxied); }
    catch (error) {
      if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify({ type: "rpc/error", error: String(error) }));
    }
  });
  client.on("close", () => clients.delete(client));
});
terminalWss.on("connection", (client, req) => {
  if (terminalSessions.size >= MAX_TERMINAL_SESSIONS) {
    client.close(1013, "Too many active terminals");
    return;
  }
  wsAlive.set(client, true);
  client.on("pong", () => wsAlive.set(client, true));
  let terminal: ReturnType<typeof createTerminalSession> | null = null;
  try {
    const url = new URL(req.url || "/terminal", "http://localhost");
    const cwd = resolveTerminalCwd(url.searchParams.get("cwd"), workspaceRoots, defaultCwd, { allowTempRoots: tempAllowRoots });
    terminal = createTerminalSession({
      cwd,
      cols: 100,
      rows: 24,
      onData: data => {
        if (client.readyState !== WebSocket.OPEN) return;
        if (client.bufferedAmount > MAX_WS_BUFFERED_BYTES) { client.terminate(); return; }
        client.send(data);
      },
      onExit: event => {
        terminalSessions.delete(client);
        if (client.readyState === WebSocket.OPEN) {
          client.send(`\r\n[Process exited ${event.exitCode}]\r\n`);
          client.close(1000, "Terminal exited");
        }
        if (shuttingDown) maybeFinishShutdown();
      },
    });
    terminalSessions.set(client, terminal);
  } catch (error) {
    console.error("[codex-webui] terminal failed", error);
    client.close(1011, "Terminal unavailable");
    return;
  }
  client.on("message", (raw, isBinary) => {
    const payloadBuf = Array.isArray(raw) ? Buffer.concat(raw) : Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
    if (!terminal || payloadBuf.byteLength > 1_000_000) return;
    if (isBinary) {
      terminal.write(payloadBuf.toString("utf8"));
      return;
    }
    try {
      const resize = normalizeTerminalResize(JSON.parse(payloadBuf.toString("utf8")));
      if (resize) terminal.resize(resize.cols, resize.rows);
    } catch { /* Terminal input is sent as binary; ignore malformed control frames. */ }
  });
  client.on("close", () => {
    terminalSessions.delete(client);
    terminal?.kill();
    terminal = null;
    if (shuttingDown) maybeFinishShutdown();
  });
  client.on("error", () => client.close());
});

async function buildFrontendBundles() {
  if (process.env.CODEX_WEBUI_SKIP_INITIAL_BUILD === "1") return;
  const targets = [
    { entry: "app.js", naming: "app.bundle.js", format: "esm" as const },
    { entry: "terminal-runtime.js", naming: "terminal.bundle.js", format: "esm" as const },
    { entry: "lottie-runtime.js", naming: "lottie.bundle.js", format: "esm" as const },
    { entry: "katex-runtime.js", naming: "katex.bundle.js", format: "esm" as const },
  ];
  for (const t of targets) {
    const entryPath = resolve(publicDir, t.entry);
    if (!existsSync(entryPath)) continue;
    const outPath = resolve(publicDir, t.naming);
    try {
      const result = await Bun.build({
        entrypoints: [entryPath],
        outdir: publicDir,
        naming: t.naming,
        target: "browser",
        format: t.format,
        minify: true,
      });
      if (!result.success) throw new Error(`Frontend build failed (${t.entry}): ${result.logs.join("\n")}`);
    } catch (error) {
      if (existsSync(outPath)) {
        console.warn(`[codex-webui] reusing existing ${t.naming}:`, error instanceof Error ? error.message : error);
      } else {
        throw error;
      }
    }
  }
}
await buildFrontendBundles();

startCodex();
server.listen(port, host, () => {
  console.log(`Codex WebUI listening on http://${host}:${port}`);
  if (passwordSetupRequired()) console.warn(`[codex-webui] LAN password setup is required; the first LAN visitor will create it in ${managedPasswordPath}`);
  if (!localhostOnly) {
    const addresses = Object.values(networkInterfaces()).flat().filter((entry): entry is NonNullable<typeof entry> => !!entry && entry.family === "IPv4" && !entry.internal);
    for (const entry of addresses) console.log(`LAN: http://${entry.address}:${port} (authentication required)`);
  }
});

function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  connected = false;
  if (restartTimer) clearTimeout(restartTimer);
  restartTimer = null;
  clearInterval(sseKeepalive);
  clearInterval(wsHeartbeat);
  clearInterval(uploadPruneTimer);
  for (const item of pending.values()) item.reject(new Error("Codex WebUI is shutting down"));
  pending.clear();
  for (const client of clients) client.terminate();
  clients.clear();
  for (const client of sseClients) client.end();
  sseClients.clear();
  wss.close();
  for (const [client, terminal] of terminalSessions) { terminal.kill(); client.terminate(); }
  terminalWss.close();
  terminateCodex();
  server.close(() => { httpClosed = true; maybeFinishShutdown(); });
  server.closeAllConnections?.();
  const forceExit = setTimeout(() => {
    terminateCodex("SIGKILL");
    process.exit(0);
  }, 5000);
  forceExit.unref();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
