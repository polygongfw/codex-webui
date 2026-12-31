export const CODEX_MOTION = Object.freeze({
  shimmer: Object.freeze({ durationMs: 2000, steps: 48, from: "-100%", to: "250%" }),
  approvalEnter: null,
  accordion: Object.freeze({ durationMs: 300, easing: "cubic-bezier(.19,1,.22,1)" }),
});

const hasDecision = (available, name) => !Array.isArray(available) || available.some((decision) => {
  if (typeof decision === "string") return decision === name;
  return decision && typeof decision === "object" && name in decision;
});

export function buildApprovalModel(request) {
  const method = request.method;
  const params = request.params || {};
  const available = params.availableDecisions;
  const base = {
    reason: params.reason || null,
    cwd: params.cwd || null,
    command: params.command || null,
    primary: { label: "Allow once", decision: "accept" },
    deny: { label: "Deny", decision: "decline" },
    cancel: null,
    leading: null,
    scoped: null,
  };

  if (method === "item/commandExecution/requestApproval") {
    let scoped = hasDecision(available, "acceptForSession")
      ? { label: "Allow this conversation", decision: "acceptForSession" }
      : null;
    if (params.proposedExecpolicyAmendment?.length && params.proposedExecpolicyAmendment.every((line) => !/[\r\n]/.test(line))) {
      scoped = {
        label: "Allow similar commands",
        decision: { acceptWithExecpolicyAmendment: { execpolicy_amendment: params.proposedExecpolicyAmendment } },
      };
    }
    const network = params.networkApprovalContext;
    if (params.proposedNetworkPolicyAmendments?.length && hasDecision(available, "applyNetworkPolicyAmendment")) {
      const amendment = params.proposedNetworkPolicyAmendments.find((entry) => entry.action === "allow") || params.proposedNetworkPolicyAmendments[0];
      const host = network?.host || amendment?.host || "";
      const leading = {
        label: amendment?.host ? `Always allow ${amendment.host}` : "Always allow",
        decision: { applyNetworkPolicyAmendment: { network_policy_amendment: amendment } },
      };
      return {
        ...base,
        kind: "network",
        identity: "Internet access",
        title: `Allow ChatGPT to connect to ${host || "the internet"}?`,
        subtitle: host ? `${host} isn't on the current network allowlist` : params.reason || null,
        scoped: hasDecision(available, "acceptForSession") ? { label: "Allow this conversation", decision: "acceptForSession" } : null,
        leading,
      };
    }
    return {
      ...base,
      kind: network ? "network" : "exec",
      identity: network ? "Internet access" : "Terminal",
      title: network ? `Allow ChatGPT to connect to ${network.host || "the internet"}?` : "Allow ChatGPT to run this command?",
      subtitle: network?.host ? `${network.host} isn't on the current network allowlist` : params.cwd || null,
      scoped,
    };
  }

  if (method === "item/fileChange/requestApproval") {
    return {
      ...base,
      kind: "patch",
      identity: "Edit files",
      title: `Allow ChatGPT to edit the following ${params.fileCount === 1 ? "file" : "files"}?`,
      subtitle: params.grantRoot || null,
      scoped: hasDecision(available, "acceptForSession")
        ? { label: "Allow all edits", decision: "acceptForSession" }
        : null,
    };
  }

  if (method === "item/permissions/requestApproval") {
    const permissions = params.permissions || {};
    const rows = permissionRows(permissions);
    const network = permissions.network?.enabled;
    const reads = rows.filter((row) => row.label === "Read").map((row) => row.value);
    const writes = rows.filter((row) => row.label === "Write").map((row) => row.value);
    const paths = [...new Set([...reads, ...writes])].join(", ");
    let action = network ? "connect to the internet" : "";
    const fileAction = reads.length && writes.length ? `view and edit the contents of ${paths}` : writes.length ? `edit the contents of ${paths}` : reads.length ? `view the contents of ${paths}` : "";
    if (action && fileAction) action += ` and ${fileAction}`; else action ||= fileAction || "use additional permissions";
    const decision = (scope) => ({ permissions, scope, strictAutoReview: false });
    const allowOnce = !Array.isArray(available) || hasDecision(available, "turn") || hasDecision(available, "accept");
    const allowSession = !Array.isArray(available) || hasDecision(available, "session") || hasDecision(available, "acceptForSession");
    return {
      ...base,
      kind: "permission",
      identity: network && !fileAction ? "Internet access" : "Permissions",
      title: `Allow ChatGPT to ${action}?`,
      subtitle: params.reason || null,
      reason: null,
      primary: allowOnce ? { label: "Allow once", decision: decision("turn") } : { label: "Allow", decision: decision("turn") },
      scoped: allowSession ? { label: "Allow this conversation", decision: decision("session") } : null,
      deny: { label: "Deny", decision: { permissions: {}, scope: "turn" } },
      cancel: null,
      permissions,
    };
  }

  throw new Error(`Unsupported approval request: ${method}`);
}

function cleanDiffPath(value = "") {
  return value.replace(/^[ab]\//, "").replace(/\t.*$/, "");
}

function normalizeSlashPath(value = "") {
  return String(value || "").replace(/\\/g, "/");
}

function relativizeDiffPath(filePath = "", cwd = "") {
  const raw = String(filePath || "");
  if (!raw || !cwd) return raw;
  const normFile = normalizeSlashPath(raw);
  let normCwd = normalizeSlashPath(cwd).replace(/\/+$/, "");
  if (/^[A-Za-z]:$/.test(normCwd)) normCwd += "/";
  if (!normCwd) return raw;
  const isWin = /^[A-Za-z]:\//.test(normFile) || /^[A-Za-z]:\//.test(normCwd);
  const cmpFile = isWin ? normFile.toLowerCase() : normFile;
  const cmpCwd = isWin ? normCwd.toLowerCase() : normCwd;
  const prefix = cmpCwd.endsWith("/") ? cmpCwd : `${cmpCwd}/`;
  if (cmpFile.startsWith(prefix)) return normFile.slice(prefix.length);
  return raw;
}

export function splitDisplayPath(rawPath = "", cwd = "") {
  const full = normalizeSlashPath(relativizeDiffPath(rawPath, cwd));
  const slash = full.lastIndexOf("/");
  if (slash < 0) return { full, dir: "", name: full };
  return { full, dir: full.slice(0, slash + 1), name: full.slice(slash + 1) };
}

export function parseUnifiedDiff(diff = "") {
  const files = [];
  const filesByPath = new Map();
  let file = null;
  let hunk = null;
  let linesAdded = 0;
  let linesDeleted = 0;
  const getOrCreateFile = (path, oldPath = "") => {
    const key = path;
    let existing = filesByPath.get(key);
    if (!existing) {
      existing = { path, oldPath, linesAdded: 0, linesDeleted: 0, hunks: [] };
      filesByPath.set(key, existing);
      files.push(existing);
    }
    return existing;
  };
  for (const raw of String(diff).split("\n")) {
    const git = raw.match(/^diff --git a\/(.+) b\/(.+)$/);
    if (git) {
      file = getOrCreateFile(git[2], git[1]);
      hunk = null;
      continue;
    }
    if (!file && raw.startsWith("+++ ")) {
      file = getOrCreateFile(cleanDiffPath(raw.slice(4)), "");
    }
    if (!file) continue;
    if (!hunk && raw.startsWith("--- ")) { if (!file.oldPath) file.oldPath = cleanDiffPath(raw.slice(4)); continue; }
    if (!hunk && raw.startsWith("+++ ")) {
      const nextPath = cleanDiffPath(raw.slice(4));
      if (nextPath && nextPath !== "/dev/null" && nextPath !== file.path && !filesByPath.has(nextPath)) {
        filesByPath.delete(file.path);
        file.path = nextPath;
        filesByPath.set(nextPath, file);
      }
      continue;
    }
    if (raw.startsWith("@@")) {
      hunk = { header: raw, lines: [] };
      file.hunks.push(hunk);
      continue;
    }
    if (!hunk && (raw.startsWith("+") || raw.startsWith("-") || raw.startsWith(" "))) {
      hunk = { header: "@@", lines: [] };
      file.hunks.push(hunk);
    }
    if (!hunk) continue;
    let type = "context";
    if (raw[0] === "+") { type = "add"; file.linesAdded++; linesAdded++; }
    else if (raw[0] === "-") { type = "delete"; file.linesDeleted++; linesDeleted++; }
    else if (raw.startsWith("\\ No newline")) type = "meta";
    hunk.lines.push({ type, text: raw.slice(type === "add" || type === "delete" || type === "context" ? 1 : 0) });
  }
  return { hasChanges: files.length > 0 && (linesAdded + linesDeleted > 0), fileCount: files.length, linesAdded, linesDeleted, files };
}

function fileChangeKind(change = {}) {
  return typeof change.kind === "string" ? change.kind : change.kind?.type || "update";
}

function wrapRawContentHunk(rawDiff, prefix) {
  const normalized = String(rawDiff || "").replace(/\r\n/g, "\n");
  const hasTrailingNewline = normalized.endsWith("\n");
  const body = hasTrailingNewline ? normalized.slice(0, -1) : normalized;
  const lines = body.split("\n");
  const header = prefix === "+" ? `@@ -0,0 +1,${lines.length} @@` : `@@ -1,${lines.length} +0,0 @@`;
  const noNewline = hasTrailingNewline ? "" : "\n\\ No newline at end of file";
  return `${header}\n${lines.map((line) => `${prefix}${line}`).join("\n")}${noNewline}`;
}

export function unifiedDiffFromFileChanges(changes = [], { cwd = "" } = {}) {
  const sections = [];
  for (const change of changes) {
    const rawPath = String(change?.path || change?.filePath || "");
    const rawDiff = String(change?.diff || change?.unified_diff || "");
    const diff = rawDiff.trimEnd();
    if (!rawPath || !diff || /[\r\n]/.test(rawPath)) continue;
    const path = relativizeDiffPath(rawPath, cwd);
    if (/^diff --git /m.test(diff)) {
      sections.push(diff);
      continue;
    }
    const kind = fileChangeKind(change);
    const hasHunk = /^@@(?:\s|$)/m.test(diff);
    const hasHeaders = /^--- /m.test(diff) && /^\+\+\+ /m.test(diff);
    const oldPath = kind === "add" ? "/dev/null" : `a/${path}`;
    const newPath = kind === "delete" ? "/dev/null" : `b/${path}`;
    let hunkBody = diff;
    let modeLine = "";
    if (!hasHunk && !hasHeaders && (kind === "add" || kind === "delete")) {
      hunkBody = wrapRawContentHunk(rawDiff, kind === "add" ? "+" : "-");
      modeLine = kind === "add" ? "new file mode 100644\n" : "deleted file mode 100644\n";
    } else if (!hasHunk && !hasHeaders && kind === "update") {
      const normalizedBody = rawDiff.replace(/\r\n/g, "\n").trimEnd();
      hunkBody = `@@\n${normalizedBody}`;
    }
    const metadata = hasHeaders
      ? hunkBody
      : `${modeLine}--- ${oldPath}\n+++ ${newPath}\n${hunkBody}`;
    sections.push(`diff --git a/${path} b/${path}\n${metadata}`);
  }
  return sections.length ? `${sections.join("\n")}\n` : "";
}

function shellWords(command = "") {
  return String(command).match(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s]+/g)?.map((word) => word.replace(/^(['"])(.*)\1$/, "$2")) || [];
}

function hasShellControl(command = "") {
  let quote = null;
  const value = String(command);
  for (let index = 0; index < value.length; index++) {
    const char = value[index];
    if (char === "\\" && quote !== "'") { index++; continue; }
    if (char === "'" || char === '"') {
      if (quote === char) quote = null;
      else if (quote == null) quote = char;
      continue;
    }
    if (quote !== "'" && (char === "`" || (char === "$" && value[index + 1] === "("))) return true;
    if (quote == null && (";&|<>\n\r".includes(char))) return true;
  }
  return false;
}

function explorationCommand(command = "") {
  if (hasShellControl(command)) return null;
  const words = shellWords(command);
  const name = words[0]?.split(/[\\/]/).at(-1);
  const hasOption = (options) => words.some((word) => options.some((option) => word === option || word.startsWith(`${option}=`)));
  if (name === "find" && hasOption(["-delete", "-exec", "-execdir", "-ok", "-okdir", "-fprint", "-fprint0", "-fprintf", "-fls"])) return null;
  if (name === "fd" && hasOption(["-x", "-X", "--exec", "--exec-batch"])) return null;
  if (["cat", "head", "tail", "bat", "less"].includes(name)) {
    const target = [...words.slice(1)].reverse().find((word) => !word.startsWith("-")) || "file";
    return { category: "read", detail: target, activeLabel: "Reading", completedLabel: "Read", animation: "local-context" };
  }
  if (["rg", "grep", "ag", "ack"].includes(name)) {
    const valueFlags = new Set(["-g", "--glob", "-t", "--type", "-T", "--type-not", "-e", "--regexp", "-f", "--file", "-A", "-B", "-C", "-m", "--max-count"]);
    let query = "";
    for (let i = 1; i < words.length; i += 1) {
      const w = words[i];
      if (valueFlags.has(w)) {
        if (w === "-e" || w === "--regexp") { query = words[i + 1] || ""; break; }
        i += 1;
        continue;
      }
      if (w.startsWith("-")) continue;
      query = w;
      break;
    }
    return { category: "search", detail: query ? `for ${query}` : "files", activeLabel: "Searching", completedLabel: "Searched", animation: "searching" };
  }
  if (["ls", "find", "fd"].includes(name)) {
    const target = words.slice(1).find((word) => !word.startsWith("-")) || "files";
    return { category: "list", detail: target === "files" ? "files" : `files in ${target}`, activeLabel: "Listing", completedLabel: "Listed", animation: "local-context" };
  }
  return null;
}

export function summarizeActivity(item) {
  const status = item.status || "completed";
  const active = status === "inProgress" || status === "running" || status === "pendingInit";
  const failed = ["failed", "declined", "errored", "interrupted", "cancelled", "canceled"].includes(status);
  if (item.type === "imageView") {
    const rawPaths = [...(Array.isArray(item.imagePaths) ? item.imagePaths : []), ...(item.path ? [item.path] : [])].filter(Boolean);
    const paths = [...new Set(rawPaths)];
    const count = paths.length;
    return {
      label: active ? "Viewing images" : failed ? "Image view failed" : count === 1 ? "Viewed image" : count === 0 ? "Viewed image" : "Viewed images",
      detail: count === 1 ? paths[0] : count ? `${count} images` : "",
      category: "image",
      animation: "local-context",
      active,
      tone: failed ? "error" : active ? "active" : "success",
    };
  }
  if (item.type === "commandExecution") {
    const command = item.command || (item.commandActions || []).map((action) => action?.command).filter(Boolean).join("\n");
    const exploration = explorationCommand(command);
    if (exploration && !failed) return {
      label: active ? exploration.activeLabel : exploration.completedLabel,
      detail: exploration.detail,
      category: exploration.category,
      animation: exploration.animation,
      active,
      tone: active ? "active" : "success",
    };
    return {
      label: active ? "Running command" : failed ? "Command failed" : "Ran command",
      detail: command || "",
      category: "command",
      animation: "run-command",
      active,
      tone: failed ? "error" : active ? "active" : "success",
    };
  }
  if (item.type === "fileChange") {
    const count = item.changes?.length || 0;
    return {
      label: active ? "Editing files" : failed ? "File edit failed" : count === 1 ? "Edited a file" : "Edited files",
      detail: (item.changes || []).map((change) => change.path || change.filePath).filter(Boolean).join(", "),
      animation: "edit-files",
      active,
      tone: failed ? "error" : active ? "active" : "success",
    };
  }
  if (item.type === "collabAgentToolCall") {
    const receivers = item.receiverThreadIds || [];
    const count = receivers.length;
    const labels = {
      spawnAgent: ["Starting side task", "Started side task"],
      sendInput: ["Sending input to side task", "Sent input to side task"],
      resumeAgent: ["Resuming side task", "Resumed side task"],
      wait: ["Waiting for side tasks", "Waited for side tasks"],
      closeAgent: ["Closing side task", "Closed side task"],
    };
    const [activeLabel, completedLabel] = labels[item.tool] || ["Updating side task", "Updated side task"];
    return {
      label: active ? activeLabel : failed ? "Side task failed" : completedLabel,
      detail: item.prompt || (count ? `${count} side task${count === 1 ? "" : "s"}` : ""),
      category: "side-task",
      animation: "local-context",
      active,
      tone: failed ? "error" : active ? "active" : "success",
    };
  }
  if (item.type === "subAgentActivity") return {
    label: item.kind === "interrupted" ? "Side task interrupted" : item.kind === "interacted" ? "Side task active" : "Side task started",
    detail: item.agentPath || item.agentThreadId || "",
    category: "side-task",
    animation: "local-context",
    active: item.kind !== "interrupted" && active,
    tone: item.kind === "interrupted" ? "error" : active ? "active" : "success",
  };
  if (item.type === "webSearch") return {
    label: active ? "Searching the web" : failed ? "Search failed" : "Searched the web",
    detail: item.query || "",
    animation: "searching",
    active,
    tone: failed ? "error" : active ? "active" : "success",
  };
  if (item.type === "reasoning") return { label: active ? "Thinking" : "Thought", detail: "", animation: "local-context", active, tone: failed ? "error" : active ? "active" : "success" };
  if (item.type === "mcpToolCall") {
    const detail = [item.server, item.tool].filter(Boolean).join(" · ") || item.type;
    const mcpFailed = failed || (!active && Boolean(item.error));
    return {
      label: active ? "Calling tool" : mcpFailed ? "Tool failed" : "Called tool",
      detail,
      category: "tool",
      animation: "local-context",
      active,
      tone: mcpFailed ? "error" : active ? "active" : "success",
    };
  }
  return { label: active ? "Working" : failed ? "Tool failed" : "Completed", detail: item.tool || item.type || "", animation: "local-context", active, tone: failed ? "error" : active ? "active" : "success" };
}

export function createReviewPreferences(value = {}) {
  return {
    mode: value.mode === "split" ? "split" : "unified",
    wrap: value.wrap === true,
    expanded: value.expanded !== false,
  };
}

export function splitDiffHunk(hunk = { lines: [] }) {
  const rows = [];
  const lines = hunk.lines || [];
  for (let index = 0; index < lines.length;) {
    const line = lines[index];
    if (line.type !== "delete" && line.type !== "add") {
      rows.push({ left: line, right: line });
      index++;
      continue;
    }
    const deletes = [];
    const adds = [];
    while (index < lines.length && lines[index].type === "delete") deletes.push(lines[index++]);
    while (index < lines.length && lines[index].type === "add") adds.push(lines[index++]);
    const count = Math.max(deletes.length, adds.length);
    for (let row = 0; row < count; row++) rows.push({ left: deletes[row] || null, right: adds[row] || null });
  }
  return rows;
}

export function permissionRows(permissions = {}) {
  const rows = [];
  if (permissions.network?.enabled) rows.push({ label: "Network", value: "Allow network access" });
  const fs = permissions.fileSystem && typeof permissions.fileSystem === "object" && !Array.isArray(permissions.fileSystem) ? permissions.fileSystem : {};
  for (const path of Array.isArray(fs.read) ? fs.read : []) rows.push({ label: "Read", value: path });
  for (const path of Array.isArray(fs.write) ? fs.write : []) rows.push({ label: "Write", value: path });
  for (const entry of Array.isArray(fs.entries) ? fs.entries : []) {
    if (!entry || typeof entry !== "object") continue;
    const path = entry.path?.path || entry.path?.pattern || entry.path?.value?.kind || "File system";
    rows.push({ label: entry.access ? entry.access[0].toUpperCase() + entry.access.slice(1) : "Access", value: path });
  }
  return rows;
}
