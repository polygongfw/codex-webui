const MAX_SINGLE_DIFF_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_DIFF_BYTES = 20 * 1024 * 1024;

export class ReviewDiffStore {
  constructor(maxEntries = 100, maxTotalBytes = MAX_TOTAL_DIFF_BYTES) {
    this.maxEntries = maxEntries;
    this.maxTotalBytes = maxTotalBytes;
    this.totalBytes = 0;
    this.entries = new Map();
  }

  #deleteKey(key) {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.totalBytes -= entry.bytes;
    this.entries.delete(key);
  }

  #evict() {
    while (this.entries.size > this.maxEntries || this.totalBytes > this.maxTotalBytes) {
      let victim = null;
      for (const [k, v] of this.entries) {
        if (!v.busy) { victim = k; break; }
      }
      if (victim == null) break;
      this.#deleteKey(victim);
    }
  }

  record({ threadId, turnId, diff }) {
    if (typeof threadId !== "string" || typeof turnId !== "string" || typeof diff !== "string" || !threadId || !turnId || !diff) return;
    const bytes = Buffer.byteLength(diff, "utf8");
    if (bytes > MAX_SINGLE_DIFF_BYTES) return;
    const key = `${threadId}\0${turnId}`;
    const existing = this.entries.get(key);
    if (existing?.diff === diff) {
      existing.pendingDiff = null;
      this.entries.delete(key);
      this.entries.set(key, existing);
      return;
    }
    if (existing?.busy) {
      existing.pendingDiff = { diff, bytes };
      return;
    }
    if (existing) this.#deleteKey(key);
    this.entries.set(key, { threadId, turnId, diff, bytes, state: "ready", busy: false, pendingDiff: null });
    this.totalBytes += bytes;
    this.#evict();
  }

  get(threadId, turnId) {
    const entry = this.entries.get(`${threadId}\0${turnId}`);
    return entry ? { threadId: entry.threadId, turnId: entry.turnId, diff: entry.diff } : null;
  }

  begin(threadId, turnId, action) {
    const entry = this.entries.get(`${threadId}\0${turnId}`);
    if (!entry) throw new Error("Review diff is unavailable or expired");
    if (entry.busy) throw new Error("Review operation is already in progress");
    if (action === "undo" && entry.state !== "ready") throw new Error("Undo is not available for this review diff");
    if (action === "reapply" && entry.state !== "undone") throw new Error("Reapply is not available for this review diff");
    entry.busy = true;
    return { threadId: entry.threadId, turnId: entry.turnId, diff: entry.diff };
  }

  finish(threadId, turnId, action, success) {
    const entry = this.entries.get(`${threadId}\0${turnId}`);
    if (!entry) return;
    entry.busy = false;
    if (success) entry.state = action === "undo" ? "undone" : "ready";
    if (entry.pendingDiff) {
      const pending = entry.pendingDiff;
      this.totalBytes = this.totalBytes - entry.bytes + pending.bytes;
      entry.diff = pending.diff;
      entry.bytes = pending.bytes;
      entry.pendingDiff = null;
      entry.state = "ready";
      this.#evict();
    }
  }

  clear() {
    this.entries.clear();
    this.totalBytes = 0;
  }
}

export function parseReviewPatchRequest(value) {
  if (!value || typeof value !== "object") throw new Error("Missing review patch parameters");
  if (Object.prototype.hasOwnProperty.call(value, "cwd") || Object.prototype.hasOwnProperty.call(value, "diff")) {
    throw new Error("Client-supplied cwd and diff are not allowed");
  }
  const { threadId, turnId, action } = value;
  if (typeof threadId !== "string" || !threadId || threadId.length > 256 || typeof turnId !== "string" || !turnId || turnId.length > 256) {
    throw new Error("Missing review patch parameters");
  }
  if (action !== "undo" && action !== "reapply") throw new Error("Unsupported review action");
  return { threadId, turnId, action };
}
