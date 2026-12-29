import { describe, expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { LOCALE_STORAGE_KEY, createDomI18n, createI18n, resolveLocale, translate, zhCNMessages } from "../public/i18n.js";

describe("WebUI i18n", () => {
  test("resolves an explicit language before the system language", () => {
    expect(resolveLocale("zh-CN", ["en-US"])).toBe("zh-CN");
    expect(resolveLocale("en", ["zh-CN"])).toBe("en");
    expect(resolveLocale("system", ["zh-Hans-CN", "en"])).toBe("zh-CN");
    expect(resolveLocale("system", ["en-US"])).toBe("en");
  });

  test("persists a supported preference and notifies subscribers", () => {
    const values = new Map<string, string>();
    const storage = { getItem: (key: string) => values.get(key) || null, setItem: (key: string, value: string) => values.set(key, value) };
    const i18n = createI18n({ storage, languages: ["en-US"] });
    let observed = "";
    i18n.subscribe(locale => { observed = locale; });
    expect(i18n.setPreference("zh-CN")).toBe(true);
    expect(i18n.locale).toBe("zh-CN");
    expect(observed).toBe("zh-CN");
    expect(values.get(LOCALE_STORAGE_KEY)).toBe("zh-CN");
    expect(i18n.setPreference("invalid")).toBe(false);
  });

  test("uses English as the fallback and interpolates translated values", () => {
    zhCNMessages["Hello {name}"] = "你好，{name}";
    expect(translate("Hello {name}", "zh-CN", { name: "Codex" })).toBe("你好，Codex");
    expect(translate("Missing {value}", "zh-CN", { value: 2 })).toBe("Missing 2");
    expect(translate("Hello {name}", "en", { name: "Codex" })).toBe("Hello Codex");
    expect(translate("3 changed files", "zh-CN")).toBe("3 个文件已更改");
    expect(translate("Worked for 2m 8s", "zh-CN")).toBe("处理耗时 2m 8s");
    expect(translate("Custom (config.toml)", "zh-CN")).toBe("自定义（config.toml）");
    expect(translate("Unrestricted access to the internet and any file on your computer", "zh-CN")).toBe("不受限制地访问互联网和此电脑上的任意文件");
    expect(translate("Choose project folder", "zh-CN")).toBe("选择项目文件夹");
    expect(translate("No side tasks", "zh-CN")).toBe("没有子任务");
    expect(translate("This task is currently running in another Codex app or CLI. Close it there, then try again.", "zh-CN")).toContain("另一个 Codex 应用或 CLI");
    expect(translate("Show 142 more", "zh-CN")).toBe("显示更多（还有 142 条）");
    expect(translate("Loading more chats…", "zh-CN")).toBe("正在加载更多对话…");
    expect(translate("Retry loading earlier messages", "zh-CN")).toBe("加载失败，点击重试");
    expect(translate("172 chats", "zh-CN")).toBe("172 个对话");
    expect(translate("Edited a file and ran a command", "zh-CN")).toBe("已编辑 1 个文件、已运行命令");
    expect(translate("Read files, edited files and ran commands", "zh-CN")).toBe("已读取文件、已编辑文件、已运行多个命令");
    expect(translate("Reason", "zh-CN")).toBe("原因");
    expect(translate("Fork & send", "zh-CN")).toBe("分叉并继续发送");
    expect(translate("Success", "zh-CN")).toBe("成功");
    expect(translate("Ran a command", "zh-CN")).toBe("已运行命令");
    expect(translate("Exit code -1", "zh-CN")).toBe("退出码 -1");
    expect(translate("Ran git status\nnpm test", "zh-CN")).toBe("已运行 git status\nnpm test");
    const brokenStorage = { getItem() { throw new Error("SecurityError"); }, setItem() { throw new Error("QuotaExceededError"); } };
    const safeI18n = createI18n({ storage: brokenStorage as unknown as Storage, languages: ["zh-CN"] });
    expect(safeI18n.locale).toBe("zh-CN");
    expect(safeI18n.setPreference("en")).toBe(true);
  });

  test("translates dynamic interface text without changing conversation content", async () => {
    const dom = new JSDOM("<!doctype html><html><body><button title='Open settings'>Settings</button><article class='message-text'>Settings</article><div class='activity-output' id='raw-output'>Running command</div><div class='activity-output'><div id='ui-output' data-i18n-ui>Image unavailable</div></div><div class='review-hunks'>Settings</div></body></html>", { url: "http://localhost" });
    const i18n = createI18n({ storage: dom.window.localStorage, languages: ["en"] });
    const binding = createDomI18n(i18n, { root: dom.window.document });
    i18n.setPreference("zh-CN");

    const button = dom.window.document.querySelector("button")!;
    expect(button.textContent).toBe("设置");
    expect(button.title).toBe("打开设置");
    expect(dom.window.document.querySelector(".message-text")!.textContent).toBe("Settings");
    expect(dom.window.document.querySelector("#raw-output")!.textContent).toBe("Running command");
    expect(dom.window.document.querySelector("#ui-output")!.textContent).toBe("图片不可用");
    expect(dom.window.document.querySelector(".review-hunks")!.textContent).toBe("Settings");
    expect(dom.window.document.documentElement.lang).toBe("zh-CN");

    const status = dom.window.document.createElement("span");
    status.textContent = "Running command";
    dom.window.document.body.append(status);
    await new Promise(resolve => dom.window.setTimeout(resolve, 0));
    expect(status.textContent).toBe("正在运行命令");

    i18n.setPreference("en");
    expect(button.textContent).toBe("Settings");
    expect(button.title).toBe("Open settings");
    expect(status.textContent).toBe("Running command");
    expect(dom.window.document.querySelector("#ui-output")!.textContent).toBe("Image unavailable");

    // Streamed code blocks insert <pre> directly inside an already-excluded .message-text.
    // Nested [data-i18n-ui] controls (like Copy) must still translate!
    i18n.setPreference("zh-CN");
    const pre = dom.window.document.createElement("pre");
    pre.className = "code-block";
    pre.innerHTML = '<button type="button" class="code-copy-button" data-copy-code data-i18n-ui aria-label="Copy">Copy</button><code>const x = 1;</code>';
    dom.window.document.querySelector(".message-text")!.append(pre);
    await new Promise(resolve => dom.window.setTimeout(resolve, 0));
    const copyBtn = pre.querySelector<HTMLButtonElement>("[data-copy-code]")!;
    expect(copyBtn.textContent).toBe("复制");
    expect(copyBtn.getAttribute("aria-label")).toBe("复制");
    expect(pre.querySelector("code")!.textContent).toBe("const x = 1;");
    binding.disconnect();
  });
});
