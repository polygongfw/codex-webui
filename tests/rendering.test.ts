import { describe, expect, test } from "bun:test";
import { agentMessageText, isImageReference, itemImageReferences, localDownloadUrl, localImageUrl, parseFileReference, renderAssistantMarkdown, renderFileMarkdown, renderItemImages } from "../public/rendering.js";
import { highlightCodeLines, parseCodexThreadLink, splitStableMarkdownPrefix, splitUserMessageLinks } from "../public/rendering-core.js";

describe("assistant Markdown and LaTeX rendering", () => {
  test("renders headings, lists and fenced code blocks", () => {
    const html = renderAssistantMarkdown("## Result\n\n- one\n- two\n\n```ts\nconst x = 1 < 2;\n```");
    expect(html).toContain("<h2>Result</h2>");
    expect(html).toContain("<li>one</li>");
    expect(html).toContain('class="language-ts"');
    expect(html).toContain('data-lang="ts"');
    expect(html).toContain('class="code-block-head"');
    expect(html).toContain('class="tok-kw"');
    expect(html).toContain("&lt;");
    expect(html).not.toContain("<p><pre");
  });

  test("highlights comments and prevents XSS in fenced code blocks", () => {
    const html = renderAssistantMarkdown("```powershell\nscrcpy --max-fps 30 # fast\n<script>alert(1)</script>\n```");
    expect(html).toContain('class="tok-cmt"');
    expect(html).toContain('class="tok-num"');
    expect(html).toContain('class="tok-type"');
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });

  test("splits completed markdown blocks safely outside fences", () => {
    const leading = `${"# Heading\n\n" + "Paragraph line with detail. ".repeat(30)}\n\n`;
    const doc = `${leading}\`\`\`ts\nconst open = true;\n\nconst stillInside = 1;`;
    const split = splitStableMarkdownPrefix(doc);
    expect(split.prefix.length).toBeGreaterThan(200);
    expect(split.tail).toContain("```ts");
    expect(split.tail).toContain("const stillInside = 1;");
    expect(split.prefix + "\n" + split.tail).toBe(doc);
  });

  test("does not treat inline triple backticks as an open fence or split loose lists", () => {
    const inlineDoc = `${"a".repeat(300)}\n\n\`\`\`inline\`\`\`\n\n${"b".repeat(350)}\n\nend`;
    const inlineSplit = splitStableMarkdownPrefix(inlineDoc);
    expect(inlineSplit.prefix.length).toBeGreaterThan(600);
    expect(inlineSplit.tail).toBe("end");

    const olDoc = `1. ${"a".repeat(320)}\n\n2. ${"b".repeat(320)}\n\n3. last`;
    expect(splitStableMarkdownPrefix(olDoc).prefix).toBe("");

    const ulDoc = `- ${"a".repeat(320)}\n\n- ${"b".repeat(320)}\n\n- last`;
    expect(splitStableMarkdownPrefix(ulDoc).prefix).toBe("");
  });

  test("balances highlight span tags across multiline comments and strings", () => {
    const jsLines = highlightCodeLines("/* line1\nline2\nline3 */", "js");
    expect(jsLines).toEqual([
      '<span class="tok-cmt">/* line1</span>',
      '<span class="tok-cmt">line2</span>',
      '<span class="tok-cmt">line3 */</span>',
    ]);
    const htmlLines = highlightCodeLines("<!-- first\nsecond -->", "html");
    expect(htmlLines).toEqual([
      '<span class="tok-cmt">&lt;!-- first</span>',
      '<span class="tok-cmt">second --&gt;</span>',
    ]);
  });

  test("renders inline and display LaTeX with KaTeX markup", () => {
    const html = renderAssistantMarkdown("Inline $E=mc^2$ and display:\n\n$$\\int_0^1 x^2 dx$$");
    expect(html).toContain('class="katex"');
    expect(html).toContain('class="katex-display"');
  });

  test("renders Codex \\(...\\) and \\[...\\] LaTeX delimiters", () => {
    const html = renderAssistantMarkdown("已定义：\n\\[\n\\rho=\\frac{|I|}{I_{\\mathrm{lim}}}\n\\]\n\n\\(\\rho\\) 越接近 1。");
    expect(html).toContain('class="katex-display"');
    expect(html).toContain('class="katex"');
    // The delimiters must be consumed, not escaped into literal "[ ... ]" text.
    expect(html).not.toContain("\\]");
    expect(html).not.toContain("\\)");
    expect(html).toContain("越接近 1");
  });

  test("leaves \\(...\\) inside code spans and fences untouched", () => {
    const html = renderAssistantMarkdown("`\\(x\\)` 保持原样\n\n```\n\\[y\\]\n```");
    expect(html).toContain("\\(x\\)");
    expect(html).toContain("\\[y\\]");
    expect(html).not.toContain('class="katex"');
  });

  test("bolds Chinese text against adjacent CJK without needing a space", () => {
    const html = renderAssistantMarkdown("**首轮可以用 T16。**原 sim 保留样本。\n\n原**“重点”**后文");
    expect(html).toContain("<strong>首轮可以用 T16。</strong>原 sim");
    expect(html).toContain("原<strong>“重点”</strong>后文");
    expect(html).not.toContain("**");
  });

  test("keeps bold inside code and leaves English emphasis unchanged", () => {
    const html = renderAssistantMarkdown("`**不该加粗**`\n\n```\n**块内**\n```\n\n**bold**text");
    expect(html).toContain("**不该加粗**");
    expect(html).toContain("**块内**");
    expect(html).toContain("<strong>bold</strong>text");
  });

  test("does not allow raw script or javascript links", () => {
    const html = renderAssistantMarkdown('<script>alert(1)</script> [bad](javascript:alert(1))');
    expect(html).not.toContain("<script");
    expect(html).not.toContain("href=\"javascript:");
    expect(renderAssistantMarkdown('<a href="javascript:alert(1)">x</a>')).not.toContain("href");
  });

  test("keeps dollar amounts as text rather than math", () => {
    const html = renderAssistantMarkdown("The price is $5 and the total is $10.");
    expect(html).not.toContain('class="katex"');
    expect(html).toContain("$5");
  });

  test("normalizes structured agent output without changing streamed text", () => {
    expect(agentMessageText({ text: "Direct message" })).toBe("Direct message");
    expect(agentMessageText({ content: [{ type: "text", text: "Part one" }, { type: "output_text", text: " and two" }] })).toBe("Part one and two");
    expect(agentMessageText({ content: [{ type: "text", value: "Fallback" }] }, "Previous output")).toBe("Fallback");
  });

  test("hides internal memory metadata and renders Codex output citations as downloads", () => {
    const source = `Workbook ready.\n\n:codex-file-citation{path="/Users/home/Downloads/旅行 计划.xlsx" purpose="output" artifact_kind="workbook"}\n\n<oai-mem-citation>\n<citation_entries>\nMEMORY.md:158-189|note=[internal note]\n</citation_entries>\n<rollout_ids>\n019fc280-1ca5-7e50-934b-ad65b18d398c\n</rollout_ids>\n</oai-mem-citation>`;
    const text = agentMessageText({ text: source });
    const html = renderAssistantMarkdown(source, { cwd: "/Users/home" });
    expect(text).toBe('Workbook ready.\n\n:codex-file-citation{path="/Users/home/Downloads/旅行 计划.xlsx" purpose="output" artifact_kind="workbook"}');
    expect(html).toContain('class="file-citation file-download"');
    expect(html).toContain('data-file-download="/Users/home/Downloads/旅行 计划.xlsx"');
    expect(html).toContain('download="旅行 计划.xlsx"');
    expect(html).not.toContain("codex-file-citation");
    expect(html).not.toContain("MEMORY.md");
    expect(html).not.toContain("oai-mem-citation");
    expect(renderAssistantMarkdown('`:codex-file-citation{path="/tmp/literal.xlsx" purpose="output"}`')).toContain('codex-file-citation');
  });

  test("renders file citations separately from external links", () => {
    const html = renderAssistantMarkdown("Changed [app.js](/Users/home/Projects/codex-webui/public/app.js:186-199) and [docs](https://example.com/docs).");
    expect(parseFileReference("/Users/home/Projects/codex-webui/public/app.js:186-199")).toEqual({ path: "/Users/home/Projects/codex-webui/public/app.js", lineStart: 186, lineEnd: 199 });
    expect(parseFileReference("https://example.com/docs")).toBeNull();
    expect(html).toContain('class="file-citation"');
    expect(html).toContain('data-file-reference="/Users/home/Projects/codex-webui/public/app.js"');
    expect(html).toContain('data-file-line-start="186"');
    expect(html).toContain('data-file-line-end="199"');
    expect(html).toContain('href="https://example.com/docs" target="_blank" rel="noopener noreferrer"');
  });

  test("downloads local files without line numbers and preserves sandbox links", () => {
    const html = renderAssistantMarkdown("[report](sandbox:/tmp/generated%20report.pdf) [source](/tmp/source.ts:12)", { cwd: "/tmp/project" });
    expect(parseFileReference("sandbox:/tmp/generated%20report.pdf")).toEqual({ path: "/tmp/generated%20report.pdf", lineStart: null, lineEnd: null });
    expect(localDownloadUrl("/tmp/generated%20report.pdf", "/tmp/project")).toBe("/api/files/download?path=%2Ftmp%2Fgenerated%2520report.pdf&cwd=%2Ftmp%2Fproject");
    expect(html).toContain('class="file-citation file-download"');
    expect(html).toContain('data-file-download="/tmp/generated%20report.pdf"');
    expect(html).toContain('href="/api/files/download?path=%2Ftmp%2Fgenerated%2520report.pdf&amp;cwd=%2Ftmp%2Fproject"');
    expect(html).toContain('download="generated report.pdf"');
    expect(html).toContain('class="file-citation" href="#file-reference" data-file-reference="/tmp/source.ts" data-file-line-start="12"');
  });

  test("routes local Markdown images through the authenticated image endpoint", () => {
    const html = renderAssistantMarkdown("![Screenshot](/tmp/codex-preview.png)", { cwd: "/tmp/project" });
    expect(isImageReference("/tmp/codex-preview.png")).toBe(true);
    expect(localImageUrl("/tmp/codex-preview.png", "/tmp/project")).toBe("/api/images/local?path=%2Ftmp%2Fcodex-preview.png&cwd=%2Ftmp%2Fproject");
    expect(html).toContain('class="message-image-button"');
    expect(html).toContain('data-image-path="/tmp/codex-preview.png"');
    expect(html).toContain('src="/api/images/local?path=%2Ftmp%2Fcodex-preview.png&amp;cwd=%2Ftmp%2Fproject"');
    expect(html).not.toContain('src="/tmp/codex-preview.png"');
  });

  test("makes local and remote image citations viewable while normal local files are downloadable", () => {
    const html = renderAssistantMarkdown("[local](/tmp/result.webp) [remote](https://example.com/result.jpg) [code](/tmp/result.ts)", { cwd: "/tmp" });
    expect(html).toContain('class="file-citation image-citation"');
    expect(html).toContain('data-image-src="/api/images/local?path=%2Ftmp%2Fresult.webp&amp;cwd=%2Ftmp"');
    expect(html).toContain('href="https://example.com/result.jpg" target="_blank" rel="noopener noreferrer" class="image-citation"');
    expect(html).toContain('class="file-citation file-download" href="/api/files/download?path=%2Ftmp%2Fresult.ts&amp;cwd=%2Ftmp"');
  });

  test("extracts structured agent and generated-image references", () => {
    const item = {
      type: "agentMessage",
      content: [
        { type: "output_text", text: "Rendered result" },
        { type: "output_image", image_url: { url: "/tmp/result.png" }, alt: "Result" },
        { type: "image", path: "/tmp/second.webp" },
      ],
    };
    expect(itemImageReferences(item)).toEqual([
      { source: "/tmp/result.png", title: "Result" },
      { source: "/tmp/second.webp", title: "second.webp" },
    ]);
    expect(renderItemImages({ type: "imageGeneration", src: "https://example.com/generated" })).toContain('data-image-src="https://example.com/generated"');
  });

  test("converts safe codex://threads links to in-app thread links and blocks arbitrary codex:// schemes", () => {
    const id = "01a277d4-eadb-7c82-8f0b-876cb31509ff";
    const html = renderAssistantMarkdown(`See [this chat](codex://threads/${id}) and [other](codex://shell/exec)`);
    expect(html).toContain(`class="codex-thread-link" href="#codex-thread" data-codex-thread="${id}"`);
    expect(html).not.toContain(`href="codex://`);
    expect(parseCodexThreadLink(`codex://threads/${id}`)).toBe(id);
    expect(parseCodexThreadLink("codex://shell/exec")).toBeNull();
    expect(splitUserMessageLinks(`Check [prev](codex://threads/${id}) now`)).toEqual([
      { type: "text", value: "Check " },
      { type: "thread", label: "prev", threadId: id },
      { type: "text", value: " now" },
    ]);
    // Literal code spans, mid-word prefixes, and overlong IDs must stay plain text.
    expect(splitUserMessageLinks(`Keep \`codex://threads/${id}\` literal`)).toEqual([
      { type: "text", value: `Keep \`codex://threads/${id}\` literal` },
    ]);
    expect(splitUserMessageLinks(`xcodex://threads/${id}`)).toEqual([
      { type: "text", value: `xcodex://threads/${id}` },
    ]);
    expect(splitUserMessageLinks(`codex://threads/${"a".repeat(70)}`)).toEqual([
      { type: "text", value: `codex://threads/${"a".repeat(70)}` },
    ]);
    // Guard against O(n^2) backtracking on long runs of '['.
    const t0 = performance.now();
    splitUserMessageLinks("[".repeat(30000) + `a](codex://threads/${id}`);
    expect(performance.now() - t0).toBeLessThan(150);
    // Uppercase scheme, multi-backtick code span, and multiline code span.
    expect(splitUserMessageLinks(`CODEX://threads/${id}`)).toEqual([
      { type: "thread", label: `CODEX://threads/${id}`, threadId: id },
    ]);
    expect(splitUserMessageLinks(`\`\`foo \`codex://threads/${id}\` bar\`\``)).toEqual([
      { type: "text", value: `\`\`foo \`codex://threads/${id}\` bar\`\`` },
    ]);
    expect(splitUserMessageLinks(`\`a\ncodex://threads/${id}\``)).toEqual([
      { type: "text", value: `\`a\ncodex://threads/${id}\`` },
    ]);
    // Plain prose with href=file:// must not be rewritten into quoted attributes.
    const proseHtml = renderAssistantMarkdown("text href=file:///tmp/a.txt more");
    expect(proseHtml).toContain("href=file:///tmp/a.txt");
    expect(proseHtml).not.toContain('href="file:///tmp/a.txt"');
  });

  test("renders GFM task checkboxes, wraps tables for horizontal scrolling, and rejects backticks in fence info strings", () => {
    const html = renderAssistantMarkdown("- [x] Done item\n- [ ] Todo item\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n```js`notfence\nhello");
    expect(html).toContain('<input type="checkbox" class="task-list-checkbox" disabled="" checked="">');
    expect(html).toContain('<input type="checkbox" class="task-list-checkbox" disabled="">');
    expect(html).toContain('<div class="table-scroll"><table>');
    expect(html).not.toContain("<pre");
    expect(html).not.toContain('class="language-js`notfence"');
    // Raw injected input elements outside task list items must be stripped.
    expect(renderAssistantMarkdown('<input type="text" onfocus="alert(1)">')).not.toContain("onfocus=");
    expect(renderAssistantMarkdown('<input type="text">')).not.toContain("<input");
    expect(renderAssistantMarkdown('<input type="checkbox" checked>')).not.toContain("<input");
    expect(renderAssistantMarkdown('<textarea><input type="checkbox" checked></textarea>')).not.toContain("<input");
    // Attribute breakout XSS vectors must remain safely quoted inside title and never spawn live elements.
    const { JSDOM } = require("jsdom");
    const checkNoLiveXss = (html: string) => {
      const dom = new JSDOM(`<!doctype html><body>${html}</body>`);
      const body = dom.window.document.body;
      expect(body.querySelectorAll("svg,img,script,iframe,input:not(.task-list-checkbox)").length).toBe(0);
      expect(body.querySelectorAll("[onload],[onerror],[onfocus],[onclick]").length).toBe(0);
      return body;
    };
    const svgAttr = renderAssistantMarkdown('<p title="<input type=checkbox><svg onload=alert(1)>">hi</p>');
    expect(checkNoLiveXss(svgAttr).querySelector("p")?.getAttribute("title")).toBe("<input type=checkbox><svg onload=alert(1)>");
    const tblAttr = renderAssistantMarkdown('<p title="<table></table><svg onload=alert(1)>">hi</p>');
    expect(checkNoLiveXss(tblAttr).querySelector("p")?.getAttribute("title")).toBe("<table></table><svg onload=alert(1)>");
    expect(tblAttr).not.toContain('class="table-scroll"');
    // data-type and checked="false" must not become checked task checkboxes.
    expect(renderAssistantMarkdown('<ul><li><input type="text" data-type="checkbox"></li></ul>')).not.toContain("<input");
    expect(renderAssistantMarkdown('<ul><li><input type="checkbox" checked="false"></li></ul>')).not.toContain("checked=");
    // Nested tables should only wrap the outermost table.
    const nested = renderAssistantMarkdown("<table><tr><td><table><tr><td>in</td></tr></table></td></tr></table>");
    expect(nested.match(/class="table-scroll"/g)?.length).toBe(1);
    // Tab-indented ``` line must be an indented code block, not a fence opener.
    const tabIndented = renderAssistantMarkdown("\t```js\n\tconst a = 1;");
    expect(tabIndented).not.toContain('class="language-js"');
    // renderFileMarkdown must enforce the same XSS and wrapping guarantees.
    const fileHtml = renderFileMarkdown('- [x] Done\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n<a href="https://example.com" title="<input type=checkbox><img src=x onerror=alert(1)>">x</a>');
    expect(fileHtml).toContain('class="task-list-checkbox"');
    expect(fileHtml).toContain('<div class="table-scroll"><table>');
    expect(checkNoLiveXss(fileHtml).querySelector("a")?.getAttribute("title")).toBe("<input type=checkbox><img src=x onerror=alert(1)>");
  });
});
