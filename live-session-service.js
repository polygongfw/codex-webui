import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { open } from "node:fs/promises";
import { StringDecoder } from "node:string_decoder";

const MAX_READ_CHUNK_BYTES = 2 * 1024 * 1024;
const MAX_CACHED_SESSIONS = 200;
let fallbackItemSeq = 0;

function contentText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map(part => part?.text || part?.input_text || part?.output_text || "").filter(Boolean).join("\n");
}

function quotedProperty(source, name) {
  const match = String(source || "").match(new RegExp(`(?:^|[,\\s{])${name}\\s*:\\s*("(?:\\\\.|[^"\\\\])*")`));
  if (!match) return "";
  try { return JSON.parse(match[1]); }
  catch { return ""; }
}

function commandFromToolInput(input) {
  if (!String(input || "").includes("tools.exec_command")) return "";
  return quotedProperty(input, "cmd");
}

function contentChangeDiff(change) {
  if (!change || !["add", "delete"].includes(change.type) || typeof change.content !== "string") return "";
  const lines = change.content.replace(/\r\n/g, "\n").split("\n");
  if (lines.at(-1) === "") lines.pop();
  if (!lines.length) return "";
  const count = lines.length;
  const added = change.type === "add";
  const header = added ? `@@ -0,0 +1,${count} @@` : `@@ -1,${count} +0,0 @@`;
  const prefix = added ? "+" : "-";
  return `${header}\n${lines.map(line => prefix + line).join("\n")}\n`;
}

function outputDetails(raw) {
  const text = contentText(raw);
  const marker = text.lastIndexOf("\nOutput:\n");
  let output = marker >= 0 ? text.slice(marker + 9) : "";
  let exitCode = null;
  const lines = output.trimEnd().split("\n");
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index].trim();
    if (!line.startsWith("{") || !line.endsWith("}")) continue;
    try {
      const parsed = JSON.parse(line);
      if (typeof parsed.output === "string") output = parsed.output;
      if (Number.isInteger(parsed.exit_code)) exitCode = parsed.exit_code;
      break;
    } catch { /* The visible output can contain non-JSON lines. */ }
  }
  const running = /Script running with (?:cell|session) ID/i.test(text);
  const failed = /Script (?:failed|error)/i.test(text) || (exitCode !== null && exitCode !== 0);
  return { output, exitCode, running, failed };
}

function messageItem(payload, eventMs = 0) {
  if (payload?.type !== "message" || payload.role !== "assistant") return null;
  const text = contentText(payload.content);
  if (!text) return null;
  return {
    id: payload.id || `host-message-${Date.now()}-${++fallbackItemSeq}`,
    type: "agentMessage",
    text,
    phase: payload.phase || "final_answer",
    ...(eventMs > 0 ? { startedAtMs: eventMs, completedAtMs: eventMs } : {}),
  };
}

function reasoningItem(payload) {
  if (payload?.type !== "reasoning") return null;
  const summary = contentText(payload.summary);
  if (!summary) return null;
  return { id: payload.id || `host-reasoning-${Date.now()}-${++fallbackItemSeq}`, type: "reasoning", summary: [summary], status: "completed" };
}

function emptyUsage() {
  return { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0, totalTokens: 0 };
}

function normalizeUsage(raw) {
  if (!raw || typeof raw !== "object") return null;
  const inputTokens = Number(raw.input_tokens ?? raw.inputTokens) || 0;
  const cachedInputTokens = Number(raw.cached_input_tokens ?? raw.cachedInputTokens) || 0;
  const outputTokens = Number(raw.output_tokens ?? raw.outputTokens) || 0;
  const reasoningOutputTokens = Number(raw.reasoning_output_tokens ?? raw.reasoningOutputTokens) || 0;
  const totalTokens = Number(raw.total_tokens ?? raw.totalTokens) || (inputTokens + outputTokens);
  return { inputTokens, cachedInputTokens, outputTokens, reasoningOutputTokens, totalTokens };
}

function addUsage(target, delta) {
  if (!target || !delta) return;
  target.inputTokens += delta.inputTokens;
  target.cachedInputTokens += delta.cachedInputTokens;
  target.outputTokens += delta.outputTokens;
  target.reasoningOutputTokens += delta.reasoningOutputTokens;
  target.totalTokens += delta.totalTokens;
}

function subtractUsage(next, prev) {
  if (!next || !prev) return next ? { ...next } : emptyUsage();
  return {
    inputTokens: Math.max(0, next.inputTokens - prev.inputTokens),
    cachedInputTokens: Math.max(0, next.cachedInputTokens - prev.cachedInputTokens),
    outputTokens: Math.max(0, next.outputTokens - prev.outputTokens),
    reasoningOutputTokens: Math.max(0, next.reasoningOutputTokens - prev.reasoningOutputTokens),
    totalTokens: Math.max(0, next.totalTokens - prev.totalTokens),
  };
}

function newState() {
  return {
    active: false,
    turn: null,
    itemIndex: new Map(),
    commandCalls: new Map(),
    activeCommandId: null,
    userSequence: 0,
    hasCompletedUserMessages: false,
    lastLegacyUserMessage: null,
    patchSequence: 0,
    lastEventAt: null,
    tokenUsage: null,
    prevTotalUsage: null,
    currentTurnId: null,
    turnUsage: new Map(),
  };
}

function upsertItem(state, item) {
  if (!state.turn || !item?.id) return;
  const index = state.itemIndex.get(item.id);
  if (index === undefined) {
    state.itemIndex.set(item.id, state.turn.items.length);
    state.turn.items.push(item);
  } else state.turn.items[index] = { ...state.turn.items[index], ...item };
}

function finishActiveCommand(state, raw) {
  if (!state.turn || !state.activeCommandId) return;
  const index = state.itemIndex.get(state.activeCommandId);
  if (index === undefined) return;
  const current = state.turn.items[index];
  const details = outputDetails(raw);
  state.turn.items[index] = {
    ...current,
    status: details.running ? "inProgress" : details.failed ? "failed" : "completed",
    aggregatedOutput: details.output || current.aggregatedOutput || "",
    ...(details.exitCode === null ? {} : { exitCode: details.exitCode }),
  };
  if (!details.running) state.activeCommandId = null;
}

export function applyRolloutEvent(state, event) {
  if (!event || typeof event !== "object") return state;
  if (typeof event.timestamp === "string") state.lastEventAt = event.timestamp;
  const parsedEventMs = typeof event.timestamp === "string" ? Date.parse(event.timestamp) : NaN;
  const eventMs = Number.isFinite(parsedEventMs) && parsedEventMs > 0 ? parsedEventMs : 0;
  const payload = event.payload || {};
  if (event.type === "event_msg" && payload.type === "task_started") {
    state.active = true;
    state.currentTurnId = payload.turn_id || null;
    if (state.currentTurnId) {
      state.turnUsage.set(state.currentTurnId, emptyUsage());
      while (state.turnUsage.size > 500) state.turnUsage.delete(state.turnUsage.keys().next().value);
    }
    state.itemIndex.clear();
    state.commandCalls.clear();
    state.activeCommandId = null;
    state.userSequence = 0;
    state.hasCompletedUserMessages = false;
    state.lastLegacyUserMessage = null;
    state.patchSequence = 0;
    state.turn = {
      id: payload.turn_id,
      status: "inProgress",
      itemsView: "full",
      items: [],
      ...(Number.isFinite(payload.started_at) ? { startedAt: payload.started_at } : {}),
    };
    return state;
  }
  if (event.type === "event_msg" && payload.type === "token_count" && payload.info && typeof payload.info === "object") {
    const info = payload.info;
    const total = normalizeUsage(info.total_token_usage);
    const last = normalizeUsage(info.last_token_usage);
    const modelContextWindow = Number(info.model_context_window) || state.tokenUsage?.modelContextWindow || 0;
    if (total || last) {
      state.tokenUsage = {
        ...(total ? { total } : {}),
        ...(last ? { last } : {}),
        modelContextWindow,
      };
      let delta = null;
      if (total && state.prevTotalUsage && total.totalTokens >= state.prevTotalUsage.totalTokens) {
        delta = subtractUsage(total, state.prevTotalUsage);
      } else if (last) {
        delta = last;
      } else if (total) {
        delta = total;
      }
      if (state.currentTurnId && delta && delta.totalTokens > 0) {
        const bucket = state.turnUsage.get(state.currentTurnId) || emptyUsage();
        addUsage(bucket, delta);
        state.turnUsage.set(state.currentTurnId, bucket);
      }
      if (total) state.prevTotalUsage = total;
    }
    return state;
  }
  if (!state.turn) return state;
  if (event.type === "event_msg" && payload.type === "task_complete" && payload.turn_id === state.turn.id) {
    state.active = false;
    state.turn.status = "completed";
    if (Number.isFinite(payload.completed_at)) state.turn.completedAt = payload.completed_at;
    for (const item of state.turn.items) if (item.status === "inProgress") item.status = "completed";
    state.activeCommandId = null;
    return state;
  }
  if (event.type === "event_msg" && payload.type === "turn_aborted" && state.active && (!payload.turn_id || payload.turn_id === state.turn.id)) {
    state.active = false;
    state.turn.status = "interrupted";
    if (Number.isFinite(payload.completed_at)) state.turn.completedAt = payload.completed_at;
    for (const item of state.turn.items) if (item.status === "inProgress") item.status = "interrupted";
    state.activeCommandId = null;
    return state;
  }
  if (event.type === "event_msg" && payload.type === "item_completed" &&
      payload.turn_id === state.turn.id && payload.item?.type === "UserMessage" && payload.item.id) {
    const { id, content } = payload.item;
    const item = {
      id,
      type: "userMessage",
      content,
      status: "completed",
      ...(eventMs > 0 ? { startedAtMs: eventMs, completedAtMs: eventMs } : {}),
    };
    const legacy = state.lastLegacyUserMessage;
    state.hasCompletedUserMessages = true;
    state.lastLegacyUserMessage = null;
    if (legacy && !state.itemIndex.has(id) && state.turn.items.at(-1)?.id === legacy.id &&
        contentText(content).trim() === legacy.text) {
      const index = state.itemIndex.get(legacy.id);
      state.itemIndex.delete(legacy.id);
      state.itemIndex.set(id, index);
      state.turn.items[index] = { ...item, legacyId: legacy.id };
    } else {
      upsertItem(state, item);
    }
    return state;
  }
  if (event.type === "event_msg" && payload.type === "user_message" && !state.hasCompletedUserMessages) {
    state.userSequence += 1;
    const text = String(payload.message || "").trim();
    // thread/read already owns the opening prompt; rollout is needed for later CLI steering messages.
    if (state.userSequence > 1 && text) {
      const id = `host-user-${state.turn.id}-${state.userSequence}`;
      upsertItem(state, {
        id,
        type: "userMessage",
        content: [{ type: "text", text }],
        status: "completed",
        ...(eventMs > 0 ? { startedAtMs: eventMs, completedAtMs: eventMs } : {}),
      });
      state.lastLegacyUserMessage = { id, text };
    }
    return state;
  }
  if (event.type === "event_msg" && payload.type === "patch_apply_end") {
    if (payload.turn_id && payload.turn_id !== state.turn.id) return state;
    const changes = Object.entries(payload.changes || {}).map(([path, change]) => ({
      path,
      kind: { type: change?.type || "update", move_path: change?.move_path || null },
      diff: change?.unified_diff || contentChangeDiff(change),
    }));
    if (changes.length) {
      state.patchSequence += 1;
      upsertItem(state, {
        id: `host-patch-${state.turn.id}-${state.patchSequence}`,
        type: "fileChange",
        status: payload.success === false ? "failed" : payload.status || "completed",
        changes,
        aggregatedOutput: payload.stderr || payload.stdout || "",
      });
    }
    return state;
  }
  if (event.type !== "response_item") return state;
  const message = messageItem(payload, eventMs);
  if (message) { upsertItem(state, message); return state; }
  const reasoning = reasoningItem(payload);
  if (reasoning) { upsertItem(state, reasoning); return state; }
  if (payload.type === "custom_tool_call") {
    const command = commandFromToolInput(payload.input);
    if (command) {
      const id = payload.id || payload.call_id;
      upsertItem(state, { id, type: "commandExecution", command, status: "inProgress", aggregatedOutput: "" });
      if (payload.call_id) state.commandCalls.set(payload.call_id, id);
      state.activeCommandId = id;
    }
    return state;
  }
  if (payload.type === "custom_tool_call_output") {
    const commandId = state.commandCalls.get(payload.call_id);
    if (commandId) state.activeCommandId = commandId;
    finishActiveCommand(state, payload.output);
    return state;
  }
  if (payload.type === "function_call_output") finishActiveCommand(state, payload.output);
  return state;
}

export function parseRollout(text) {
  const state = newState();
  for (const line of String(text || "").split("\n")) {
    if (!line.trim()) continue;
    try { applyRolloutEvent(state, JSON.parse(line)); }
    catch { /* A partially-written final line is retried on the next read. */ }
  }
  return state;
}

function splitCompleteUtf8(buffer) {
  if (!buffer || !buffer.length) return { text: "", pending: Buffer.alloc(0) };
  let cut = buffer.length;
  // Walk backwards at most 3 bytes to find a potential incomplete trailing UTF-8 sequence.
  let i = buffer.length - 1;
  while (i >= 0 && i >= buffer.length - 4 && (buffer[i] & 0xc0) === 0x80) i -= 1;
  if (i >= 0 && buffer[i] >= 0xc0) {
    const lead = buffer[i];
    const expected = (lead & 0xe0) === 0xc0 ? 2 : (lead & 0xf0) === 0xe0 ? 3 : (lead & 0xf8) === 0xf0 ? 4 : 1;
    if (buffer.length - i < expected) cut = i;
  }
  return {
    text: cut > 0 ? buffer.subarray(0, cut).toString("utf8") : "",
    pending: cut < buffer.length ? Buffer.from(buffer.subarray(cut)) : Buffer.alloc(0),
  };
}

function initEntry(ino) {
  return {
    offset: 0,
    ino,
    size: 0,
    mtimeMs: 0,
    remainder: "",
    pendingUtf8: Buffer.alloc(0),
    state: newState(),
    snapshotDirty: true,
    usageDirty: true,
    cachedSnapshot: null,
    cachedUsage: null,
  };
}

function getSnapshot(entry) {
  if (entry.snapshotDirty || !entry.cachedSnapshot) {
    entry.cachedSnapshot = {
      active: entry.state.active,
      lastEventAt: entry.state.lastEventAt,
      turn: entry.state.active && entry.state.turn ? structuredClone(entry.state.turn) : null,
    };
    entry.snapshotDirty = false;
  }
  return entry.cachedSnapshot;
}

function getUsage(entry) {
  if (entry.usageDirty || !entry.cachedUsage) {
    entry.cachedUsage = {
      tokenUsage: entry.state.tokenUsage ? structuredClone(entry.state.tokenUsage) : null,
      turnUsage: Object.fromEntries(entry.state.turnUsage),
    };
    entry.usageDirty = false;
  }
  return entry.cachedUsage;
}

function applyChunkLines(state, remainder, text) {
  const lines = (remainder + text).split("\n");
  const nextRemainder = lines.pop() || "";
  for (const line of lines) {
    if (!line.trim()) continue;
    try { applyRolloutEvent(state, JSON.parse(line)); }
    catch { /* Ignore malformed historical records. */ }
  }
  return nextRemainder;
}

export class LiveSessionStore {
  #entries = new Map();
  #pendingAsync = new Map();
  #generation = 0;

  #touchEntry(path, entry) {
    this.#entries.delete(path);
    this.#entries.set(path, entry);
    while (this.#entries.size > MAX_CACHED_SESSIONS) {
      this.#entries.delete(this.#entries.keys().next().value);
    }
  }

  #sync(path) {
    let entry = this.#entries.get(path);
    const fd = openSync(path, "r");
    try {
      const st = fstatSync(fd);
      const size = st.size;
      const ino = st.ino;
      const mtimeMs = st.mtimeMs;
      if (!entry || size < entry.offset || (entry.ino && ino && entry.ino !== ino)) {
        entry = initEntry(ino);
      }
      if (size > entry.offset) {
        const buf = Buffer.alloc(Math.min(MAX_READ_CHUNK_BYTES, size - entry.offset));
        let offset = entry.offset;
        let pendingUtf8 = entry.pendingUtf8;
        let remainder = entry.remainder;
        while (offset < size) {
          const want = Math.min(buf.length, size - offset);
          const bytesRead = readSync(fd, buf, 0, want, offset);
          if (bytesRead <= 0) break;
          offset += bytesRead;
          const chunk = pendingUtf8.length ? Buffer.concat([pendingUtf8, buf.subarray(0, bytesRead)]) : buf.subarray(0, bytesRead);
          const decoded = splitCompleteUtf8(chunk);
          pendingUtf8 = decoded.pending;
          remainder = applyChunkLines(entry.state, remainder, decoded.text);
        }
        entry.offset = offset;
        entry.pendingUtf8 = pendingUtf8;
        entry.remainder = remainder;
        entry.snapshotDirty = true;
        entry.usageDirty = true;
      }
      entry.ino = ino;
      entry.size = size;
      entry.mtimeMs = mtimeMs;
      this.#touchEntry(path, entry);
      return entry;
    } finally { closeSync(fd); }
  }

  async #readUsageAsyncInternal(path, gen, attempt = 0) {
    const fh = await open(path, "r");
    try {
      const st = await fh.stat();
      const size = st.size;
      const ino = st.ino;
      const mtimeMs = st.mtimeMs;
      const existing = this.#entries.get(path);
      if (existing && size === existing.offset && (!existing.ino || !ino || existing.ino === ino)) {
        this.#touchEntry(path, existing);
        return getUsage(existing);
      }
      const canAppend = Boolean(existing && size > existing.offset && (!existing.ino || !ino || existing.ino === ino));
      const startOffset = canAppend ? existing.offset : 0;
      let offset = startOffset;
      let pendingUtf8 = canAppend ? Buffer.from(existing.pendingUtf8) : Buffer.alloc(0);
      let remainder = canAppend ? existing.remainder : "";
      const stagedLines = canAppend ? [] : null;
      const workingState = canAppend ? null : newState();
      if (size > offset) {
        const buf = Buffer.alloc(Math.min(MAX_READ_CHUNK_BYTES, size - offset));
        while (offset < size) {
          if (gen !== this.#generation) return null;
          const want = Math.min(buf.length, size - offset);
          const { bytesRead } = await fh.read(buf, 0, want, offset);
          if (bytesRead <= 0) break;
          offset += bytesRead;
          const chunk = pendingUtf8.length ? Buffer.concat([pendingUtf8, buf.subarray(0, bytesRead)]) : buf.subarray(0, bytesRead);
          const decoded = splitCompleteUtf8(chunk);
          pendingUtf8 = decoded.pending;
          if (workingState) {
            remainder = applyChunkLines(workingState, remainder, decoded.text);
          } else {
            const lines = (remainder + decoded.text).split("\n");
            remainder = lines.pop() || "";
            // If incremental append is huge (>4k lines), restart async from offset 0 onto local state to avoid unbounded buffering.
            if (stagedLines.length + lines.length > 4000) {
              await fh.close();
              return this.#readUsageAsyncFull(path, gen);
            }
            for (const line of lines) if (line.trim()) stagedLines.push(line);
          }
          if (offset < size) await new Promise((resolve) => setImmediate(resolve));
        }
      }
      if (gen !== this.#generation) return null;
      const latest = this.#entries.get(path);
      if (workingState) {
        if (latest && latest.ino === ino && latest.offset >= offset) {
          return getUsage(latest);
        }
        const fresh = {
          offset,
          ino,
          size,
          mtimeMs,
          remainder,
          pendingUtf8,
          state: workingState,
          snapshotDirty: true,
          usageDirty: true,
          cachedSnapshot: null,
          cachedUsage: null,
        };
        this.#touchEntry(path, fresh);
        return getUsage(fresh);
      }
      if (!latest || latest.ino !== ino || latest.offset !== startOffset) {
        if (attempt < 1) {
          await fh.close();
          return this.#readUsageAsyncFull(path, gen);
        }
        return latest ? getUsage(latest) : getUsage(initEntry(ino));
      }
      for (const line of stagedLines) {
        try { applyRolloutEvent(latest.state, JSON.parse(line)); }
        catch { /* Ignore malformed historical records. */ }
      }
      latest.offset = offset;
      latest.pendingUtf8 = pendingUtf8;
      latest.remainder = remainder;
      latest.size = size;
      latest.mtimeMs = mtimeMs;
      latest.snapshotDirty = true;
      latest.usageDirty = true;
      this.#touchEntry(path, latest);
      return getUsage(latest);
    } finally {
      await fh.close().catch(() => {});
    }
  }

  async #readUsageAsyncFull(path, gen) {
    const fh = await open(path, "r");
    try {
      const st = await fh.stat();
      const size = st.size;
      const ino = st.ino;
      const mtimeMs = st.mtimeMs;
      const workingState = newState();
      let offset = 0;
      let pendingUtf8 = Buffer.alloc(0);
      let remainder = "";
      if (size > 0) {
        const buf = Buffer.alloc(Math.min(MAX_READ_CHUNK_BYTES, size));
        while (offset < size) {
          if (gen !== this.#generation) return null;
          const want = Math.min(buf.length, size - offset);
          const { bytesRead } = await fh.read(buf, 0, want, offset);
          if (bytesRead <= 0) break;
          offset += bytesRead;
          const chunk = pendingUtf8.length ? Buffer.concat([pendingUtf8, buf.subarray(0, bytesRead)]) : buf.subarray(0, bytesRead);
          const decoded = splitCompleteUtf8(chunk);
          pendingUtf8 = decoded.pending;
          remainder = applyChunkLines(workingState, remainder, decoded.text);
          if (offset < size) await new Promise((resolve) => setImmediate(resolve));
        }
      }
      if (gen !== this.#generation) return getUsage({ ...initEntry(ino), state: workingState });
      const latest = this.#entries.get(path);
      if (latest && latest.ino === ino && latest.offset >= offset) {
        return getUsage(latest);
      }
      const entry = {
        offset,
        ino,
        size,
        mtimeMs,
        remainder,
        pendingUtf8,
        state: workingState,
        snapshotDirty: true,
        usageDirty: true,
        cachedSnapshot: null,
        cachedUsage: null,
      };
      this.#touchEntry(path, entry);
      return getUsage(entry);
    } finally {
      await fh.close().catch(() => {});
    }
  }

  read(path) {
    return getSnapshot(this.#sync(path));
  }

  readUsage(path) {
    return getUsage(this.#sync(path));
  }

  async readUsageAsync(path) {
    const existingPending = this.#pendingAsync.get(path);
    if (existingPending) return existingPending;
    const gen = this.#generation;
    const task = this.#readUsageAsyncInternal(path, gen).then((usage) => usage ?? { tokenUsage: null, turnUsage: {} });
    this.#pendingAsync.set(path, task);
    try {
      return await task;
    } finally {
      if (this.#pendingAsync.get(path) === task) this.#pendingAsync.delete(path);
    }
  }

  clear() {
    this.#generation += 1;
    this.#entries.clear();
    this.#pendingAsync.clear();
  }
}
