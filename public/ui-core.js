export const DEFAULT_TURN_PAGE_SIZE = 5;
export const THREAD_LIST_PAGE_SIZE = 100;
export const MAX_THREAD_LIST_PAGES = 100;
export const DEFAULT_PROJECT_THREAD_LIMIT = 20;
export const PROJECT_THREAD_NO_COLLAPSE_LIMIT = 25;
export const PROJECT_THREAD_PAGE_STEP = 50;

export function pathBasename(input = "") {
  const raw = String(input || "").trim();
  if (!raw) return "";
  const cleaned = raw.replace(/[\\/]+$/, "");
  if (!cleaned) return raw.includes("\\") ? "\\" : "/";
  if (/^[A-Za-z]:$/.test(cleaned)) return `${cleaned}\\`;
  const parts = cleaned.split(/[\\/]+/).filter(Boolean);
  return parts.at(-1) || cleaned;
}

export function normalizePathKey(input = "") {
  const raw = String(input || "").trim();
  if (!raw) return "";
  let normalized = raw.replace(/\\/g, "/");
  const isUnc = normalized.startsWith("//");
  normalized = normalized.replace(/\/{2,}/g, "/");
  if (isUnc) normalized = `/${normalized}`;
  if (/^[A-Za-z]:\/?$/.test(normalized)) return `${normalized[0].toLowerCase()}:/`;
  if (normalized === "/" || normalized === "//") return normalized;
  normalized = normalized.replace(/\/+$/, "");
  if (/^[A-Za-z]:\//.test(normalized) || normalized.startsWith("//")) return normalized.toLowerCase();
  return normalized;
}

export function mergeThreadLists(existing = [], incoming = [], { replace = false } = {}) {
  const base = replace ? [] : (Array.isArray(existing) ? existing : []);
  const byId = new Map();
  for (const thread of base) {
    if (thread?.id != null) byId.set(String(thread.id), thread);
  }
  for (const thread of Array.isArray(incoming) ? incoming : []) {
    if (thread?.id == null) continue;
    const id = String(thread.id);
    const previous = byId.get(id);
    byId.set(id, previous ? { ...previous, ...thread } : thread);
  }
  return [...byId.values()].sort((a, b) => {
    const recencyA = Number(a.recencyAt ?? a.updatedAt ?? a.createdAt) || 0;
    const recencyB = Number(b.recencyAt ?? b.updatedAt ?? b.createdAt) || 0;
    return recencyB - recencyA;
  });
}

export function isUnsupportedParamError(error) {
  const message = String(error?.message || error || "");
  return /unknown (?:field|parameter|argument)|unrecognized|invalid params|unexpected field/i.test(message);
}

export function createLatestRequestGate() {
  let generation = 0;
  return {
    next() { generation += 1; return generation; },
    isCurrent(value) { return value === generation; },
  };
}

export function createTurnWindow(turns, pageSize = DEFAULT_TURN_PAGE_SIZE, currentStart, loadMore = 0) {
  const total = Array.isArray(turns) ? turns.length : 0;
  const safePage = Math.max(1, pageSize);
  const baseStart = currentStart == null ? Math.max(0, total - safePage) : Math.max(0, Math.min(currentStart, total));
  const start = Math.max(0, baseStart - Math.max(0, loadMore));
  return { visible: turns.slice(start), hiddenCount: start, start, total };
}

export function selectModelState(models, requestedModel) {
  const catalog = Array.isArray(models) ? models : [];
  const selected = catalog.find((item) => item.model === requestedModel)
    || catalog.find((item) => item.isDefault)
    || catalog[0]
    || { model: "", defaultReasoningEffort: "medium", supportedReasoningEfforts: [] };
  const efforts = (selected.supportedReasoningEfforts || []).map((item) => item.reasoningEffort).filter(Boolean);
  const effort = efforts.includes(selected.defaultReasoningEffort)
    ? selected.defaultReasoningEffort
    : (efforts[0] || selected.defaultReasoningEffort || "medium");
  return { model: selected.model, effort, efforts: efforts.length ? efforts : [effort] };
}

export function filterAppModels(models) {
  return Array.isArray(models) ? [...models] : [];
}

export function normalizeModelDisplay(rawName, stripPrefix = false) {
  const value = String(rawName || "").trim().replace(/^(?:GPT-){2,}/i, "GPT-");
  if (!value) return "";
  if (!stripPrefix) return value;
  return value.replace(/^GPT-/i, "").trim() || value;
}

export function modelProviderOf(modelId = "") {
  const raw = String(modelId || "").trim();
  const slash = raw.indexOf("/");
  return slash > 0 ? raw.slice(0, slash) : "";
}

export function modelSupportedEfforts(model) {
  const list = Array.isArray(model?.supportedReasoningEfforts) ? model.supportedReasoningEfforts : [];
  return list.map((item) => (typeof item === "string" ? item : item?.reasoningEffort)).filter(Boolean);
}

export function resolveEffectiveModelState({
  models = [],
  activeThread = null,
  savedModel = "",
  savedEffortFor = () => "",
  configDefaultModel = "",
  configDefaultEffort = "",
} = {}) {
  const catalog = Array.isArray(models) ? models : [];
  const find = (id) => (id ? catalog.find((item) => item.model === id) || null : null);
  const threadModelId = typeof activeThread?.model === "string" ? activeThread.model.trim() : "";
  const threadEffort = typeof activeThread?.reasoningEffort === "string" ? activeThread.reasoningEffort.trim() : "";
  const useThread = Boolean(threadModelId);

  let modelId = "";
  let selected = null;
  if (useThread) {
    modelId = threadModelId;
    selected = find(threadModelId);
  } else {
    selected = find(savedModel) || find(configDefaultModel) || catalog.find((item) => item.isDefault) || catalog[0] || null;
    modelId = selected?.model || savedModel || configDefaultModel || "";
  }

  const missingFromCatalog = Boolean(modelId && catalog.length && !selected);
  const hasExplicitEffortsArray = Array.isArray(selected?.supportedReasoningEfforts);
  const efforts = modelSupportedEfforts(selected);
  const hasEffortOptions = selected ? efforts.length > 0 : Boolean(threadEffort);
  const savedEffort = modelId ? (savedEffortFor(modelId) || "") : "";

  let effort = "";
  if (selected && hasEffortOptions) {
    const candidates = useThread
      ? [threadEffort, savedEffort, selected.defaultReasoningEffort, efforts[0]]
      : [savedEffort, modelId === configDefaultModel ? configDefaultEffort : "", selected.defaultReasoningEffort, efforts[0]];
    effort = candidates.find((value) => value && efforts.includes(value)) || efforts[0];
  } else if (selected && hasExplicitEffortsArray) {
    effort = selected.defaultReasoningEffort || threadEffort || "none";
  } else if (useThread) {
    effort = threadEffort || savedEffort || "";
  } else if (modelId && modelId === configDefaultModel) {
    effort = savedEffort || configDefaultEffort || "";
  } else {
    effort = savedEffort || configDefaultEffort || "";
  }

  return {
    model: modelId,
    entry: selected,
    effort,
    efforts,
    hasEffortOptions,
    missingFromCatalog,
  };
}

export function filterModelsByQuery(models = [], query = "") {
  const catalog = Array.isArray(models) ? models : [];
  const needle = String(query || "").trim().toLowerCase();
  if (!needle) return catalog;
  return catalog.filter((item) => {
    const haystack = [item?.model, item?.displayName, item?.description, modelProviderOf(item?.model)]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return haystack.includes(needle);
  });
}

function escapeRegExp(value = "") {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const MENTION_TRAIL_BOUNDARY = "(?=$|[^A-Za-z0-9_./:+-]|[.,;:!?)]+(?=$|\\s|\\r?\\n|[^A-Za-z0-9_./:+-]))";

export function hasMentionTokenInText(text = "", tokenValue = "", trigger = "@") {
  const source = String(text || "");
  const needle = String(tokenValue || "").trim();
  if (!source || !needle) return false;
  const sigil = escapeRegExp(trigger === "$" ? "$" : "@");
  const escaped = escapeRegExp(needle);
  return new RegExp(`(?<=^|[^A-Za-z0-9._+-])${sigil}${escaped}${MENTION_TRAIL_BOUNDARY}`).test(source);
}

export function removeMentionFromText(text = "", tokenValue = "", trigger = "@") {
  const source = String(text || "");
  const needle = String(tokenValue || "").trim();
  if (!source || !needle) return source;
  const sigil = escapeRegExp(trigger === "$" ? "$" : "@");
  const escaped = escapeRegExp(needle);
  const soloLine = new RegExp(`(?:^|\\r?\\n)[ \\t]*${sigil}${escaped}[ \\t]*(?=\\r?\\n|$)`, "g");
  const single = new RegExp(`(?<=^|[^A-Za-z0-9._+-])${sigil}${escaped}${MENTION_TRAIL_BOUNDARY}`);
  let next = source.replace(soloLine, "");
  next = next.replace(/^(?:\r?\n)+/, "");
  for (let guard = 0; guard < 200; guard += 1) {
    const match = single.exec(next);
    if (!match) break;
    let start = match.index;
    let end = start + match[0].length;
    let leftWs = start;
    while (leftWs > 0 && (next[leftWs - 1] === " " || next[leftWs - 1] === "\t")) leftWs -= 1;
    let rightWs = end;
    while (rightWs < next.length && (next[rightWs] === " " || next[rightWs] === "\t")) rightWs += 1;
    const atLineStart = leftWs === 0 || next[leftWs - 1] === "\n" || next[leftWs - 1] === "\r";
    const atLineEnd = rightWs === next.length || next[rightWs] === "\n" || next[rightWs] === "\r";
    const replacement = (leftWs < start && rightWs > end && !atLineStart && !atLineEnd) ? " " : "";
    next = next.slice(0, leftWs) + replacement + next.slice(rightWs);
  }
  return next.replace(/^(?:\r?\n)+/, "");
}

export function resolveComposerPlaceholder({
  followUpType,
  composerMode = "local",
  cloudStartingState,
  isBackgroundSubagentsPanelVisible = false,
  isGoalModeActive = false,
  isPlanModeActive = false,
  placeholderText,
  isHome = false,
} = {}) {
  if (isGoalModeActive) return "Describe your goal, define measurable outcomes for best results";
  if (isPlanModeActive) return "Describe your task to generate a plan...";
  if (placeholderText != null) return placeholderText;
  if (followUpType === "cloud") {
    if (composerMode === "local") return "Create a new local task that references this cloud task";
    if (cloudStartingState === "working-tree") return "Create a new cloud task that includes your current code and will reference this task";
    return "Follow-up to this cloud task";
  }
  if (followUpType === "local") {
    if (composerMode === "cloud") return "Follow-up in a new cloud task";
    return isBackgroundSubagentsPanelVisible
      ? "Ask for follow up changes or @ to tag an agent"
      : "Ask for follow-up changes";
  }
  if (isHome && composerMode === "local") return "Do anything";
  return composerMode === "cloud"
    ? "Ask Codex to do anything in the cloud"
    : "Ask ChatGPT anything. @ to use plugins or mention files";
}

export function getComposerAutocomplete(text, cursor = text.length) {
  const value = String(text || "");
  const end = Math.max(0, Math.min(Number.isFinite(cursor) ? cursor : value.length, value.length));
  const before = value.slice(0, end);
  const slash = before.match(/^\s*\/([^\s/]*)$/);
  if (slash) {
    const start = before.lastIndexOf("/");
    return { type: "slash", query: slash[1], start, end };
  }
  const token = before.match(/(?:^|[^A-Za-z0-9._+/\\-])([@$])([^\s@$]*)$/);
  if (!token) return null;
  const sigil = token[1];
  const query = token[2];
  if (sigil === "$" && /^\d+(?:\.\d+)?$/.test(query)) return null;
  const start = before.lastIndexOf(sigil);
  return { type: sigil === "$" ? "skill" : "mention", query, start, end };
}

export function findDirectSlashCommand(text = "") {
  const trimmed = String(text || "").trim();
  if (!trimmed.startsWith("/") || trimmed.includes("\n")) return null;
  const match = trimmed.match(/^\/([a-z][a-z0-9-]*)(?:\s+([\s\S]+))?$/i);
  if (!match) return null;
  return { id: match[1].toLowerCase(), args: (match[2] || "").trim() };
}

export function applyComposerSuggestion(text, match, replacement) {
  const value = String(text || "");
  if (!match || match.start < 0 || match.end < match.start) return { text: value, cursor: value.length };
  const before = value.slice(0, match.start);
  const after = value.slice(match.end);
  const needsSpace = after.length === 0 || !/^\s/.test(after);
  const inserted = String(replacement || "") + (needsSpace ? " " : "");
  return { text: before + inserted + after, cursor: before.length + inserted.length };
}
