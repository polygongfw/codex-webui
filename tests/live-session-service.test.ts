import { describe, expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { LiveSessionStore, parseRollout } from "../live-session-service.js";

const line = (type: string, payload: any, timestamp = "2026-08-11T06:26:25.000Z") => JSON.stringify({ timestamp, type, payload }) + "\n";

describe("Desktop-style live session reader", () => {
  test("reconstructs an active CLI command and its available output", () => {
    const input = [
      line("event_msg", { type: "task_started", turn_id: "turn-1", started_at: 10 }),
      line("event_msg", { type: "user_message", message: "Start the task." }),
      line("response_item", { type: "message", id: "msg-1", role: "assistant", phase: "commentary", content: [{ type: "output_text", text: "Running now." }] }),
      line("response_item", { type: "custom_tool_call", id: "tool-1", call_id: "call-1", name: "exec", input: 'const r = await tools.exec_command({cmd:"for i in 1 2; do echo $i; done",workdir:"/tmp"}); text(r);' }),
      line("response_item", { type: "custom_tool_call_output", call_id: "call-1", output: "Script running with cell ID 5\nWall time 11.1 seconds\nOutput:\n1\n" }),
      line("event_msg", { type: "user_message", message: "Also check the stylesheet." }),
      line("event_msg", {
        type: "patch_apply_end",
        call_id: "exec-1",
        turn_id: "turn-1",
        stdout: "Success. Updated the following files:\nM /tmp/app.css\n",
        stderr: "",
        success: true,
        status: "completed",
        changes: {
          "/tmp/app.css": { type: "update", unified_diff: "@@ -1 +1 @@\n-old\n+new\n", move_path: null },
          "/tmp/new.ts": { type: "add", content: "export const ready = true;\n" },
        },
      }),
    ].join("");
    const state = parseRollout(input);
    expect(state.active).toBe(true);
    expect(state.turn.status).toBe("inProgress");
    expect(state.turn.items.find((item: any) => item.type === "agentMessage")).toMatchObject({ text: "Running now.", phase: "commentary" });
    expect(state.turn.items.find((item: any) => item.type === "commandExecution")).toMatchObject({ command: "for i in 1 2; do echo $i; done", status: "inProgress", aggregatedOutput: "1\n" });
    expect(state.turn.items.filter((item: any) => item.type === "userMessage")).toEqual([
      expect.objectContaining({ content: [{ type: "text", text: "Also check the stylesheet." }] }),
    ]);
    expect(state.turn.items.find((item: any) => item.type === "fileChange")).toMatchObject({
      status: "completed",
      changes: [{
        path: "/tmp/app.css",
        kind: { type: "update", move_path: null },
        diff: "@@ -1 +1 @@\n-old\n+new\n",
      }, {
        path: "/tmp/new.ts",
        kind: { type: "add", move_path: null },
        diff: "@@ -0,0 +1,1 @@\n+export const ready = true;\n",
      }],
    });
  });

  test("increments without rereading history and stops exposing a completed turn", () => {
    const directory = mkdtempSync(join(tmpdir(), "codex-live-session-"));
    const path = join(directory, "rollout.jsonl");
    const store = new LiveSessionStore();
    try {
      writeFileSync(path, line("event_msg", { type: "task_started", turn_id: "turn-2", started_at: 20 }) + line("response_item", { type: "custom_tool_call", id: "tool-2", call_id: "call-2", name: "exec", input: 'const r=await tools.exec_command({cmd:"bun test"}); text(r);' }));
      expect(store.read(path).turn.items[0]).toMatchObject({ command: "bun test", status: "inProgress" });
      appendFileSync(path, line("response_item", { type: "custom_tool_call_output", call_id: "call-2", output: [{ type: "input_text", text: "Script completed\nWall time 1.0 seconds\nOutput:\n" }, { type: "input_text", text: '{"exit_code":0,"output":"2 pass\\n"}' }] }));
      expect(store.read(path).turn.items[0]).toMatchObject({ status: "completed", aggregatedOutput: "2 pass\n", exitCode: 0 });
      appendFileSync(path, line("event_msg", { type: "task_complete", turn_id: "turn-2", completed_at: 22 }));
      expect(store.read(path)).toMatchObject({ active: false, turn: null });
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  test("stops exposing an interrupted turn", () => {
    const input = [
      line("event_msg", { type: "task_started", turn_id: "turn-aborted", started_at: 40 }),
      line("response_item", { type: "custom_tool_call", id: "tool-aborted", call_id: "call-aborted", name: "exec", input: 'const r=await tools.exec_command({cmd:"sleep 60"}); text(r);' }),
      line("event_msg", { type: "turn_aborted", turn_id: "turn-aborted", reason: "interrupted", completed_at: 42 }),
    ].join("");
    const state = parseRollout(input);
    expect(state.active).toBe(false);
    expect(state.turn).toMatchObject({ id: "turn-aborted", status: "interrupted", completedAt: 42 });
    expect(state.turn.items[0]).toMatchObject({ status: "interrupted" });

    const directory = mkdtempSync(join(tmpdir(), "codex-live-session-"));
    const path = join(directory, "rollout.jsonl");
    const store = new LiveSessionStore();
    try {
      writeFileSync(path, input);
      expect(store.read(path)).toMatchObject({ active: false, turn: null });
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  test("appends CLI steering and file edits once during incremental reads", () => {
    const directory = mkdtempSync(join(tmpdir(), "codex-live-session-"));
    const path = join(directory, "rollout.jsonl");
    const store = new LiveSessionStore();
    try {
      writeFileSync(path,
        line("event_msg", { type: "task_started", turn_id: "turn-3", started_at: 30 })
        + line("event_msg", { type: "user_message", message: "Initial prompt" }),
      );
      expect(store.read(path).turn.items).toHaveLength(0);

      appendFileSync(path,
        line("event_msg", { type: "user_message", message: "Steer the active task" }, "2026-08-11T06:26:26.000Z")
        + line("event_msg", {
          type: "patch_apply_end",
          turn_id: "turn-3",
          success: true,
          status: "completed",
          changes: { "/tmp/live.ts": { type: "update", unified_diff: "@@ -1 +1 @@\n-a\n+b\n", move_path: null } },
        }, "2026-08-11T06:26:27.000Z"),
      );
      const updated = store.read(path).turn;
      expect(updated.items).toHaveLength(2);
      expect(updated.items[0]).toMatchObject({
        id: "host-user-turn-3-2",
        type: "userMessage",
        content: [{ type: "text", text: "Steer the active task" }],
      });
      expect(updated.items[1]).toMatchObject({
        id: "host-patch-turn-3-1",
        type: "fileChange",
        changes: [{ path: "/tmp/live.ts", diff: "@@ -1 +1 @@\n-a\n+b\n" }],
      });
      expect(store.read(path).turn.items).toHaveLength(2);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  test("replays completed user items with the app-server IDs and preserves repeated steers", () => {
    const userItem = (id: string, text: string, turnId = "turn-live") =>
      line("event_msg", {
        type: "item_completed",
        turn_id: turnId,
        item: { type: "UserMessage", id, content: [{ type: "text", text }] },
      });
    const input = [
      line("event_msg", { type: "task_started", turn_id: "turn-live" }),
      line("event_msg", { type: "user_message", message: "Opening prompt" }),
      userItem("opening-item", "Opening prompt"),
      line("response_item", { type: "message", role: "assistant", id: "commentary-item", phase: "commentary", content: [{ type: "output_text", text: "Working." }] }),
      userItem("other-turn-item", "Wrong turn", "older-turn"),
      userItem("steer-item-one", "Continue"),
      userItem("steer-item-one", "Continue"),
      line("event_msg", { type: "user_message", message: "Continue" }),
      userItem("steer-item-two", "Continue"),
    ].join("");
    const { turn } = parseRollout(input);
    expect(turn.items.map((item: any) => item.id)).toEqual([
      "opening-item", "commentary-item", "steer-item-one", "steer-item-two",
    ]);
    expect(turn.items[2]).toMatchObject({
      type: "userMessage", content: [{ type: "text", text: "Continue" }], status: "completed",
    });
  });

  test("stops exposing an interrupted turn when the abort omits its turn id", () => {
    const input = [
      line("event_msg", { type: "task_started", turn_id: "turn-aborted-no-id", started_at: 50 }),
      line("response_item", { type: "custom_tool_call", id: "tool-aborted-no-id", call_id: "call-aborted-no-id", name: "exec", input: 'const r=await tools.exec_command({cmd:"sleep 60"}); text(r);' }),
      line("event_msg", { type: "turn_aborted", reason: "interrupted", completed_at: 52 }),
    ].join("");
    const state = parseRollout(input);
    expect(state.active).toBe(false);
    expect(state.turn).toMatchObject({ id: "turn-aborted-no-id", status: "interrupted", completedAt: 52 });
    expect(state.turn.items[0]).toMatchObject({ status: "interrupted" });
  });

  test("keeps the live turn when an abort names a different turn", () => {
    const input = [
      line("event_msg", { type: "task_started", turn_id: "turn-current", started_at: 60 }),
      line("event_msg", { type: "turn_aborted", turn_id: "turn-previous", reason: "interrupted", completed_at: 61 }),
    ].join("");
    const state = parseRollout(input);
    expect(state.active).toBe(true);
    expect(state.turn).toMatchObject({ id: "turn-current", status: "inProgress" });
  });

  test("aggregates cumulative and per-turn token usage with cache hits", () => {
    const dir = mkdtempSync(join(tmpdir(), "codex-usage-test-"));
    const path = join(dir, "rollout.jsonl");
    try {
      const input = [
        line("event_msg", { type: "task_started", turn_id: "t1", started_at: 100 }),
        line("event_msg", { type: "token_count", info: { total_token_usage: { input_tokens: 1000, cached_input_tokens: 800, output_tokens: 200, total_tokens: 1200 }, last_token_usage: { input_tokens: 1000, cached_input_tokens: 800, output_tokens: 200, total_tokens: 1200 }, model_context_window: 10000 } }),
        line("event_msg", { type: "task_complete", turn_id: "t1", completed_at: 105 }),
        line("event_msg", { type: "task_started", turn_id: "t2", started_at: 200 }),
        line("event_msg", { type: "token_count", info: { total_token_usage: { input_tokens: 3000, cached_input_tokens: 2600, output_tokens: 500, total_tokens: 3500 }, last_token_usage: { input_tokens: 2000, cached_input_tokens: 1800, output_tokens: 300, total_tokens: 2300 }, model_context_window: 10000 } }),
        line("event_msg", { type: "task_complete", turn_id: "t2", completed_at: 210 }),
      ].join("");
      writeFileSync(path, input);
      const store = new LiveSessionStore();
      const usage = store.readUsage(path);
      expect(usage.tokenUsage).toEqual({
        total: { inputTokens: 3000, cachedInputTokens: 2600, outputTokens: 500, reasoningOutputTokens: 0, totalTokens: 3500 },
        last: { inputTokens: 2000, cachedInputTokens: 1800, outputTokens: 300, reasoningOutputTokens: 0, totalTokens: 2300 },
        modelContextWindow: 10000,
      });
      expect(usage.turnUsage.t1.totalTokens).toBe(1200);
      expect(usage.turnUsage.t2.totalTokens).toBe(2300);
      expect(usage.turnUsage.t2.cachedInputTokens).toBe(1800);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("readUsageAsync matches readUsage across initial and incremental appends", async () => {
    const dir = mkdtempSync(join(tmpdir(), "codex-usage-async-"));
    const path = join(dir, "rollout.jsonl");
    const store = new LiveSessionStore();
    try {
      writeFileSync(path,
        line("event_msg", { type: "task_started", turn_id: "t1", started_at: 100 })
        + line("event_msg", { type: "token_count", info: { total_token_usage: { input_tokens: 500, cached_input_tokens: 300, output_tokens: 100, total_tokens: 600 }, last_token_usage: { input_tokens: 500, cached_input_tokens: 300, output_tokens: 100, total_tokens: 600 }, model_context_window: 8000 } }),
      );
      const [a, b] = await Promise.all([store.readUsageAsync(path), store.readUsageAsync(path)]);
      expect(a).toEqual(b);
      expect(a.turnUsage.t1.totalTokens).toBe(600);
      appendFileSync(path,
        line("event_msg", { type: "task_complete", turn_id: "t1", completed_at: 102 })
        + line("event_msg", { type: "task_started", turn_id: "t2", started_at: 110 })
        + line("event_msg", { type: "token_count", info: { total_token_usage: { input_tokens: 1500, cached_input_tokens: 1200, output_tokens: 300, total_tokens: 1800 }, last_token_usage: { input_tokens: 1000, cached_input_tokens: 900, output_tokens: 200, total_tokens: 1200 }, model_context_window: 8000 } }),
      );
      const next = await store.readUsageAsync(path);
      expect(next.turnUsage.t2.totalTokens).toBe(1200);
      expect(next).toEqual(store.readUsage(path));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("preserves split multibyte UTF-8 across chunk boundaries and concurrent sync/async reads", async () => {
    const dir = mkdtempSync(join(tmpdir(), "codex-utf8-async-"));
    const path = join(dir, "rollout.jsonl");
    const store = new LiveSessionStore();
    try {
      const chunkBytes = 2 * 1024 * 1024;
      const prefix = line("event_msg", { type: "task_started", turn_id: "tu", started_at: 1 });
      const msgHead = '{"timestamp":"2026-08-11T06:26:25.000Z","type":"event_msg","payload":{"type":"user_message","message":"';
      const padLen = chunkBytes - Buffer.byteLength(prefix + msgHead, "utf8") - 1;
      expect(padLen).toBeGreaterThan(0);
      // Byte 2MiB falls strictly inside the 3-byte UTF-8 sequence for "中".
      const msg1 = `${msgHead}${"x".repeat(padLen)}中文测试"}}\n`;
      const fullBuf = Buffer.from(prefix + msg1, "utf8");
      expect(fullBuf[chunkBytes - 1]).toBe(0xe4);
      const tokenLine = line("event_msg", { type: "token_count", info: { total_token_usage: { input_tokens: 700, cached_input_tokens: 500, output_tokens: 100, total_tokens: 800 }, last_token_usage: { input_tokens: 700, cached_input_tokens: 500, output_tokens: 100, total_tokens: 800 }, model_context_window: 8000 } });
      writeFileSync(path, Buffer.concat([fullBuf, Buffer.from(tokenLine, "utf8")]));
      const asyncP = store.readUsageAsync(path);
      const syncSnap = store.read(path);
      const asyncUsage = await asyncP;
      expect(syncSnap.active).toBe(true);
      expect(asyncUsage.turnUsage.tu.totalTokens).toBe(800);
      expect(asyncUsage).toEqual(store.readUsage(path));
      store.clear();
      const postClear = await store.readUsageAsync(path);
      expect(postClear.turnUsage.tu.totalTokens).toBe(800);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("reconstructs Desktop function_call, apply_patch, MCP, and item_completed tool events without duplicates", () => {
    const input = [
      line("event_msg", { type: "task_started", turn_id: "turn-desk", started_at: 100 }),
      line("response_item", {
        type: "function_call",
        id: "fc_call-cmd-1",
        call_id: "call-cmd-1",
        name: "exec_command",
        arguments: JSON.stringify({ cmd: "bun test", workdir: "D:\\proj" }),
      }),
      line("response_item", {
        type: "function_call",
        id: "fc_call-stdin-1",
        call_id: "call-stdin-1",
        name: "write_stdin",
        arguments: JSON.stringify({ chars: "", session_id: 123 }),
      }),
      line("response_item", {
        type: "function_call",
        id: "fc_call-mcp-1",
        call_id: "call-mcp-1",
        name: "getStatus",
        namespace: "mcp__whistle_mcp",
        arguments: JSON.stringify({ verbose: true }),
      }),
      line("response_item", {
        type: "custom_tool_call",
        id: "ctc_call-patch-1",
        call_id: "call-patch-1",
        name: "apply_patch",
        input: "*** Begin Patch\n*** Add File: D:\\proj\\a.js\n+export const ok = 1;\n*** End Patch\n",
      }),
    ].join("");
    const active = parseRollout(input);
    expect(active.active).toBe(true);
    expect(active.turn.items.map((i: any) => [i.id, i.type, i.status])).toEqual([
      ["call-cmd-1", "commandExecution", "inProgress"],
      ["call-mcp-1", "mcpToolCall", "inProgress"],
      ["call-patch-1", "fileChange", "inProgress"],
    ]);
    expect(active.turn.items[0]).toMatchObject({ command: "bun test", cwd: "D:\\proj" });
    expect(active.turn.items[1]).toMatchObject({ server: "whistle-mcp", tool: "getStatus", arguments: { verbose: true } });
    expect(active.turn.items[2]).toMatchObject({ changes: [{ path: "D:\\proj\\a.js", kind: { type: "add", move_path: null } }] });

    const done = parseRollout(input + [
      line("response_item", {
        type: "function_call_output",
        call_id: "call-cmd-1",
        output: "Chunk ID: abc\nWall time: 0.3 seconds\nProcess exited with code 1\nOriginal token count: 10\nOutput:\nFAIL boom\n",
      }),
      line("event_msg", {
        type: "item_completed",
        turn_id: "turn-desk",
        item: {
          type: "CommandExecution",
          id: "call-cmd-1",
          command: ["pwsh.exe", "-NoProfile", "-Command", "bun test"],
          parsed_cmd: [{ type: "unknown", cmd: "bun test" }],
          status: "failed",
          aggregated_output: "FAIL boom\n",
          exit_code: 1,
        },
      }),
      line("response_item", {
        type: "custom_tool_call_output",
        call_id: "call-patch-1",
        output: "Exit code: 0\nWall time: 0 seconds\nOutput:\nSuccess. Updated the following files:\nA D:\\proj\\a.js\n",
      }),
      line("event_msg", {
        type: "item_completed",
        turn_id: "turn-desk",
        item: {
          type: "McpToolCall",
          id: "call-mcp-1",
          server: "whistle-mcp",
          tool: "getStatus",
          arguments: { verbose: true },
          status: "completed",
          result: { ok: true },
        },
      }),
      line("event_msg", {
        type: "item_completed",
        turn_id: "turn-desk",
        item: {
          type: "FileChange",
          id: "call-patch-1",
          status: "completed",
          changes: { "D:\\proj\\a.js": { type: "add", content: "export const ok = 1;\n" } },
        },
      }),
    ].join(""));
    expect(done.turn.items).toHaveLength(3);
    expect(done.turn.items[0]).toMatchObject({ id: "call-cmd-1", command: "bun test", status: "failed", exitCode: 1, aggregatedOutput: "FAIL boom\n" });
    expect(done.turn.items[1]).toMatchObject({ id: "call-mcp-1", status: "completed", result: { ok: true } });
    expect(done.turn.items[2]).toMatchObject({ id: "call-patch-1", status: "completed", changes: [{ path: "D:\\proj\\a.js", diff: "@@ -0,0 +1,1 @@\n+export const ok = 1;\n" }] });
  });

  test("keeps running exec_command active on Process running output, handles view_image, preserves commentary phase, and ignores unrelated write_stdin output", () => {
    const input = [
      line("event_msg", { type: "task_started", turn_id: "turn-edge", started_at: 200 }),
      line("response_item", { type: "message", id: "msg-c", role: "assistant", phase: "commentary", content: [{ type: "output_text", text: "Checking..." }] }),
      line("event_msg", { type: "item_completed", turn_id: "turn-edge", item: { type: "AgentMessage", id: "msg-c", content: [{ type: "Text", text: "Checking..." }] } }),
      line("response_item", { type: "function_call", call_id: "cmd-bg", name: "exec_command", arguments: JSON.stringify({ cmd: "sleep 30" }) }),
      line("response_item", { type: "function_call_output", call_id: "cmd-bg", output: "Chunk ID: 1\nWall time: 5s\nProcess running with session ID 99\nOutput:\n" }),
      line("response_item", { type: "function_call", call_id: "stdin-poll", name: "write_stdin", arguments: JSON.stringify({ chars: "", session_id: 99 }) }),
      line("response_item", { type: "function_call_output", call_id: "stdin-poll", output: "Chunk ID: 2\nProcess exited with code 0\nOutput:\ndone\n" }),
      line("response_item", { type: "custom_tool_call_output", call_id: "unknown-custom", output: "Exit code: 1\nOutput:\nignored\n" }),
      line("response_item", { type: "function_call", call_id: "cmd-body-exit", name: "exec_command", arguments: JSON.stringify({ cmd: "echo Exit code: 1" }) }),
      line("response_item", { type: "function_call_output", call_id: "cmd-body-exit", output: "Chunk ID: 3\nProcess exited with code 0\nOutput:\nExit code: 1\n" }),
      line("response_item", { type: "function_call", call_id: "img-1", name: "view_image", arguments: JSON.stringify({ path: "C:\\tmp\\shot.png" }) }),
      line("event_msg", { type: "item_completed", turn_id: "turn-edge", item: { type: "ImageView", id: "img-1", path: "file:///C:/tmp/shot.png" } }),
    ].join("");
    const st = parseRollout(input);
    expect(st.turn.items[0]).toMatchObject({ id: "msg-c", type: "agentMessage", phase: "commentary" });
    expect(st.turn.items[1]).toMatchObject({ id: "cmd-bg", type: "commandExecution", status: "inProgress" });
    expect(st.turn.items[2]).toMatchObject({ id: "cmd-body-exit", type: "commandExecution", status: "completed", exitCode: 0 });
    expect(st.turn.items[3]).toMatchObject({ id: "img-1", type: "imageView", path: "file:///C:/tmp/shot.png", status: "completed" });
    expect(st.turn.items).toHaveLength(4);
  });

  test("falls back cleanly to full async reread when incremental append exceeds line cap", async () => {
    const dir = mkdtempSync(join(tmpdir(), "codex-usage-full-fallback-"));
    const path = join(dir, "rollout.jsonl");
    const store = new LiveSessionStore();
    try {
      writeFileSync(path,
        line("event_msg", { type: "task_started", turn_id: "tf1", started_at: 100 })
        + line("event_msg", { type: "token_count", info: { total_token_usage: { input_tokens: 100, cached_input_tokens: 0, output_tokens: 50, total_tokens: 150 }, last_token_usage: { input_tokens: 100, cached_input_tokens: 0, output_tokens: 50, total_tokens: 150 }, model_context_window: 8000 } }),
      );
      const first = await store.readUsageAsync(path);
      expect(first.turnUsage.tf1.totalTokens).toBe(150);
      const filler = line("event_msg", { type: "user_message", message: "tick" }).repeat(4200);
      appendFileSync(path,
        filler
        + line("event_msg", { type: "task_complete", turn_id: "tf1", completed_at: 105 })
        + line("event_msg", { type: "task_started", turn_id: "tf2", started_at: 110 })
        + line("event_msg", { type: "token_count", info: { total_token_usage: { input_tokens: 400, cached_input_tokens: 100, output_tokens: 150, total_tokens: 550 }, last_token_usage: { input_tokens: 300, cached_input_tokens: 100, output_tokens: 100, total_tokens: 400 }, model_context_window: 8000 } }),
      );
      const second = await store.readUsageAsync(path);
      expect(second.turnUsage.tf1.totalTokens).toBe(150);
      expect(second.turnUsage.tf2.totalTokens).toBe(400);
      expect(second.tokenUsage.total.totalTokens).toBe(550);
      expect(store.read(path)).toMatchObject({ active: true });
      appendFileSync(path, line("event_msg", { type: "task_complete", turn_id: "tf2", completed_at: 120 }));
      expect(store.read(path)).toMatchObject({ active: false, turn: null });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
