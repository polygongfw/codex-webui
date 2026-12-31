import { describe, expect, test } from "bun:test";
import { DEFAULT_TURN_PAGE_SIZE, THREAD_LIST_PAGE_SIZE, applyComposerSuggestion, createLatestRequestGate, createTurnWindow, filterAppModels, filterModelsByQuery, findDirectSlashCommand, getComposerAutocomplete, hasMentionTokenInText, isUnsupportedParamError, mergeThreadLists, modelProviderOf, normalizeModelDisplay, normalizePathKey, pathBasename, removeMentionFromText, resolveComposerPlaceholder, resolveEffectiveModelState, selectModelState } from "../public/ui-core.js";

describe("conversation turn window", () => {
  test("uses a small default page for fast first paint", () => {
    expect(DEFAULT_TURN_PAGE_SIZE).toBe(5);
  });

  test("opens a long conversation with only the newest turns", () => {
    const turns = Array.from({ length: 2693 }, (_, i) => ({ id: `turn-${i}` }));
    const view = createTurnWindow(turns, 80);
    expect(view.visible).toHaveLength(80);
    expect(view.visible[0].id).toBe("turn-2613");
    expect(view.hiddenCount).toBe(2613);
  });

  test("loads an older page without losing the newest turns", () => {
    const turns = Array.from({ length: 200 }, (_, i) => ({ id: `turn-${i}` }));
    const first = createTurnWindow(turns, 80);
    const second = createTurnWindow(turns, 80, first.start, 80);
    expect(second.visible).toHaveLength(160);
    expect(second.visible[0].id).toBe("turn-40");
    expect(second.visible.at(-1)?.id).toBe("turn-199");
    expect(second.hiddenCount).toBe(40);
  });
});

describe("latest request gate", () => {
  test("invalidates an older async response when a new request starts", () => {
    const gate = createLatestRequestGate();
    const oldRequest = gate.next();
    const currentRequest = gate.next();
    expect(gate.isCurrent(oldRequest)).toBe(false);
    expect(gate.isCurrent(currentRequest)).toBe(true);
  });
});

describe("model selection", () => {
  test("keeps the full catalog for the desktop model picker", () => {
    const models = [
      { model: "gpt-6-astra", displayName: "GPT-6-Astra" },
      { model: "o3", displayName: "o3" },
      { model: "codex-mini", displayName: "Codex Mini" },
      { id: "gpt-6.1-sol", displayName: "GPT-6.1-Sol" },
      { id: "group/fast", displayName: "Fast routing group" },
    ];
    expect(filterAppModels(models)).toEqual(models);
    expect(filterAppModels(models)).not.toBe(models);
    expect(filterAppModels(null)).toEqual([]);
  });

  test("selects a model and its advertised default effort", () => {
    const models = [
      { model: "gpt-6-luna", defaultReasoningEffort: "medium", supportedReasoningEfforts: [{ reasoningEffort: "medium" }] },
      { model: "gpt-6.1-sol", defaultReasoningEffort: "low", supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "xhigh" }] },
    ];
    expect(selectModelState(models, "gpt-6.1-sol")).toEqual({ model: "gpt-6.1-sol", effort: "low", efforts: ["low", "xhigh"] });
  });

  test("falls back to the catalog default when saved model is missing", () => {
    const models = [
      { model: "gpt-6-astra", isDefault: true, defaultReasoningEffort: "medium", supportedReasoningEfforts: [{ reasoningEffort: "medium" }] },
    ];
    expect(selectModelState(models, "removed-model").model).toBe("gpt-6-astra");
  });
});

describe("composer placeholder", () => {
  test("matches the native state priority and follow-up variants", () => {
    expect(resolveComposerPlaceholder({ isGoalModeActive: true, isPlanModeActive: true })).toBe("Describe your goal, define measurable outcomes for best results");
    expect(resolveComposerPlaceholder({ isPlanModeActive: true })).toBe("Describe your task to generate a plan...");
    expect(resolveComposerPlaceholder({ placeholderText: "Waiting for worktree setup…" })).toBe("Waiting for worktree setup…");
    expect(resolveComposerPlaceholder({ followUpType: "local", composerMode: "local" })).toBe("Ask for follow-up changes");
    expect(resolveComposerPlaceholder({ followUpType: "local", composerMode: "local", isBackgroundSubagentsPanelVisible: true })).toBe("Ask for follow up changes or @ to tag an agent");
    expect(resolveComposerPlaceholder({ followUpType: "cloud", composerMode: "local" })).toBe("Create a new local task that references this cloud task");
    expect(resolveComposerPlaceholder({ followUpType: "cloud", composerMode: "cloud", cloudStartingState: "working-tree" })).toBe("Create a new cloud task that includes your current code and will reference this task");
    expect(resolveComposerPlaceholder({ composerMode: "cloud" })).toBe("Ask Codex to do anything in the cloud");
    expect(resolveComposerPlaceholder({ isHome: true, composerMode: "local" })).toBe("Do anything");
  });
});

describe("composer autocomplete", () => {
  test("recognizes slash commands only on the first line", () => {
    expect(getComposerAutocomplete("/pla", 4)).toEqual({ type: "slash", query: "pla", start: 0, end: 4 });
    expect(getComposerAutocomplete("  /model", 8)).toEqual({ type: "slash", query: "model", start: 2, end: 8 });
    expect(getComposerAutocomplete("line1\n/plan", 11)).toBeNull();
    expect(getComposerAutocomplete("explain /plan", 13)).toBeNull();
  });

  test("recognizes @ mentions after spaces or CJK text and ignores emails or paths", () => {
    const match = getComposerAutocomplete("review @pack next", 12);
    expect(match).toEqual({ type: "mention", query: "pack", start: 7, end: 12 });
    expect(applyComposerSuggestion("review @pack next", match!, "@package.json")).toEqual({ text: "review @package.json next", cursor: 20 });
    expect(getComposerAutocomplete("看看@pack", 7)).toEqual({ type: "mention", query: "pack", start: 2, end: 7 });
    expect(getComposerAutocomplete("mail@example.com", 16)).toBeNull();
    expect(getComposerAutocomplete("foo/@bar", 8)).toBeNull();
    expect(getComposerAutocomplete("C:\\foo\\$bar", 11)).toBeNull();
  });

  test("recognizes $ skill triggers, ignores prices, and parses direct slash commands", () => {
    expect(getComposerAutocomplete("用$doc", 5)).toEqual({ type: "skill", query: "doc", start: 1, end: 5 });
    expect(getComposerAutocomplete("cost $100", 9)).toBeNull();
    expect(findDirectSlashCommand("/status")).toEqual({ id: "status", args: "" });
    expect(findDirectSlashCommand("/goal Ship phase 1")).toEqual({ id: "goal", args: "Ship phase 1" });
    expect(findDirectSlashCommand("/a\nb")).toBeNull();
  });

  test("adds a trailing space when completing at the end", () => {
    const slash = getComposerAutocomplete("/plan", 5)!;
    expect(applyComposerSuggestion("/plan", slash, "/plan")).toEqual({ text: "/plan ", cursor: 6 });
  });
});

describe("thread list pagination and cross-platform paths", () => {
  test("uses the app-server maximum page size", () => {
    expect(THREAD_LIST_PAGE_SIZE).toBe(100);
  });

  test("extracts basenames for both POSIX and Windows paths", () => {
    expect(pathBasename("D:\\projects\\codex-webui")).toBe("codex-webui");
    expect(pathBasename("D:\\sample_git\\")).toBe("sample_git");
    expect(pathBasename("D:\\")).toBe("D:\\");
    expect(pathBasename("/Users/dev/project/")).toBe("project");
    expect(pathBasename("D:/mixed/path\\leaf")).toBe("leaf");
  });

  test("normalizes path keys consistently across Windows separators and casing", () => {
    expect(normalizePathKey("D:\\sample_git\\")).toBe("d:/sample_git");
    expect(normalizePathKey("d:/Sample_Git")).toBe("d:/sample_git");
    expect(normalizePathKey("D:\\")).toBe("d:/");
    expect(normalizePathKey("/Users/Dev/Project/")).toBe("/Users/Dev/Project");
    expect(normalizePathKey("/")).toBe("/");
  });

  test("merges thread pages without losing older entries and replaces on full sweep", () => {
    const existing = [
      { id: "a", name: "Old A", recencyAt: 100 },
      { id: "b", name: "Old B", recencyAt: 50 },
      { id: "c", name: "Older C", recencyAt: 10 },
    ];
    const incoming = [
      { id: "d", name: "New D", recencyAt: 200 },
      { id: "a", name: "Updated A", recencyAt: 150 },
    ];
    const merged = mergeThreadLists(existing, incoming, { replace: false });
    expect(merged.map(t => t.id)).toEqual(["d", "a", "b", "c"]);
    expect(merged.find(t => t.id === "a")?.name).toBe("Updated A");

    const replaced = mergeThreadLists(existing, incoming, { replace: true });
    expect(replaced.map(t => t.id)).toEqual(["d", "a"]);
  });

  test("recognizes unsupported parameter errors for graceful fallback", () => {
    expect(isUnsupportedParamError(new Error("unknown field `useStateDbOnly`"))).toBe(true);
    expect(isUnsupportedParamError(new Error("Invalid params: unexpected field"))).toBe(true);
    expect(isUnsupportedParamError(new Error("network timeout"))).toBe(false);
  });
});

describe("model display, sync, and composer mentions", () => {
  const catalog = [
    { model: "openai/gpt-5.6-sol", displayName: "GPT-GPT-5.6 Sol (OpenAI 官方)", isDefault: true, defaultReasoningEffort: "medium", supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "medium" }, { reasoningEffort: "high" }] },
    { model: "openxlab/deepseek-v4.1-flash", displayName: "DeepSeek V4.1 Flash (OpenXLab)", defaultReasoningEffort: "high", supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "high" }, { reasoningEffort: "max" }] },
    { model: "tme/deepseek-v4.1-flash", displayName: "DeepSeek-V4.1-Flash (TME)", defaultReasoningEffort: "medium", supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "medium" }, { reasoningEffort: "high" }, { reasoningEffort: "max" }] },
    { model: "tme/glm-5.3", displayName: "GLM-5.3 (TME)", defaultReasoningEffort: "none", supportedReasoningEfforts: [] },
  ];

  test("deduplicates repeated GPT- prefixes without dropping provider labels", () => {
    expect(normalizeModelDisplay("GPT-GPT-5.6 Sol (OpenAI 官方)", false)).toBe("GPT-5.6 Sol (OpenAI 官方)");
    expect(normalizeModelDisplay("GPT-GPT-5.6 Sol (OpenAI 官方)", true)).toBe("5.6 Sol (OpenAI 官方)");
    expect(normalizeModelDisplay("DeepSeek-V4.1-Flash (TME)", true)).toBe("DeepSeek-V4.1-Flash (TME)");
    expect(modelProviderOf("tme/glm-5.3")).toBe("tme");
    expect(modelProviderOf("o3")).toBe("");
  });

  test("prefers active thread model and effort over saved preferences", () => {
    const resolved = resolveEffectiveModelState({
      models: catalog,
      activeThread: { id: "t1", model: "tme/deepseek-v4.1-flash", reasoningEffort: "max" },
      savedModel: "openai/gpt-5.6-sol",
      savedEffortFor: () => "low",
      configDefaultModel: "openxlab/deepseek-v4.1-flash",
      configDefaultEffort: "max",
    });
    expect(resolved.model).toBe("tme/deepseek-v4.1-flash");
    expect(resolved.effort).toBe("max");
    expect(resolved.hasEffortOptions).toBe(true);
    expect(resolved.missingFromCatalog).toBe(false);
  });

  test("falls back to config.toml defaults on new chat before catalog isDefault", () => {
    const resolved = resolveEffectiveModelState({
      models: catalog,
      activeThread: null,
      savedModel: "",
      configDefaultModel: "openxlab/deepseek-v4.1-flash",
      configDefaultEffort: "max",
    });
    expect(resolved.model).toBe("openxlab/deepseek-v4.1-flash");
    expect(resolved.effort).toBe("max");
  });

  test("does not fabricate medium effort for models with empty supportedReasoningEfforts", () => {
    const resolved = resolveEffectiveModelState({
      models: catalog,
      activeThread: { id: "t2", model: "tme/glm-5.3", reasoningEffort: "none" },
    });
    expect(resolved.model).toBe("tme/glm-5.3");
    expect(resolved.hasEffortOptions).toBe(false);
    expect(resolved.efforts).toEqual([]);
    expect(resolved.effort).toBe("none");
  });

  test("keeps removed thread model visible and flagged as missing from catalog", () => {
    const resolved = resolveEffectiveModelState({
      models: catalog,
      activeThread: { id: "t3", model: "legacy/deleted-model", reasoningEffort: "high" },
      savedModel: "openai/gpt-5.6-sol",
    });
    expect(resolved.model).toBe("legacy/deleted-model");
    expect(resolved.effort).toBe("high");
    expect(resolved.missingFromCatalog).toBe(true);
  });

  test("filters models across id, provider, displayName, and description", () => {
    expect(filterModelsByQuery(catalog, "openxlab").map(m => m.model)).toEqual(["openxlab/deepseek-v4.1-flash"]);
    expect(filterModelsByQuery(catalog, "glm").map(m => m.model)).toEqual(["tme/glm-5.3"]);
    expect(filterModelsByQuery(catalog, "5.6").map(m => m.model)).toEqual(["openai/gpt-5.6-sol"]);
  });

  test("removes mention and skill tokens cleanly without prefix collisions or skipped duplicates", () => {
    expect(removeMentionFromText("review @package.json please", "package.json")).toBe("review please");
    expect(removeMentionFromText("@src/a.ts check this", "src/a.ts")).toBe("check this");
    expect(removeMentionFromText("line1\n@src/a.ts\nline2", "src/a.ts")).toBe("line1\nline2");
    expect(removeMentionFromText("@a\n\nb", "a", "@")).toBe("b");
    expect(removeMentionFromText("x @a @a @a y", "a", "@")).toBe("x y");
    expect(removeMentionFromText("看看@package.json好吗", "package.json")).toBe("看看好吗");
    expect(removeMentionFromText("用$documents:documents帮我", "documents:documents", "$")).toBe("用帮我");
    expect(hasMentionTokenInText("看看@package.json", "package.json", "@")).toBe(true);
    expect(hasMentionTokenInText("用$documents:documents", "documents:documents", "$")).toBe(true);
    expect(hasMentionTokenInText("check @README.md", "README", "@")).toBe(false);
    expect(hasMentionTokenInText("use $documents:documents", "documents", "$")).toBe(false);
    expect(hasMentionTokenInText("see @foo.bar:12", "foo.bar", "@")).toBe(false);
    expect(hasMentionTokenInText("@foo+bar", "foo", "@")).toBe(false);
    expect(removeMentionFromText("check @README.md", "README", "@")).toBe("check @README.md");
    expect(removeMentionFromText("use $documents:documents", "documents", "$")).toBe("use $documents:documents");
  });
});
