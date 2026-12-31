import { Marked } from "marked";
import createDOMPurify from "dompurify";

const md = new Marked({ gfm: true, breaks: true });
const fileMd = new Marked({ gfm: true, breaks: false });

let katexEngine = null;
export function setKatexEngine(engine) {
  if (engine && typeof engine.renderToString === "function") katexEngine = engine;
}
export function hasKatexEngine() {
  return Boolean(katexEngine);
}

const escapeHtml = (value = "") => String(value).replace(/[&<>"']/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[char]));

function makeStashNonce(source = "") {
  let nonce;
  do {
    const rand = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().replace(/-/g, "").slice(0, 12)
      : Math.random().toString(36).slice(2, 14);
    nonce = `CX${rand}`;
  } while (source.includes(nonce));
  return nonce;
}

const stash = (store, nonce, html) => {
  const token = `\uE000${nonce}_${store.length}\uE001`;
  store.push(html);
  return token;
};

const decodeAttribute = (value = "") => String(value)
  .replaceAll("&amp;", "&")
  .replaceAll("&quot;", '"')
  .replaceAll("&#39;", "'")
  .replaceAll("&lt;", "<")
  .replaceAll("&gt;", ">");

export function agentMessageText(item = {}, fallback = "") {
  let text;
  if (typeof item.text === "string") text = item.text;
  else if (typeof item.content === "string") text = item.content;
  else if (!Array.isArray(item.content)) text = fallback;
  else text = item.content.map((part) => {
    if (typeof part === "string") return part;
    if (!part || typeof part !== "object") return "";
    return typeof part.text === "string" ? part.text
      : typeof part.content === "string" ? part.content
        : typeof part.value === "string" ? part.value : "";
  }).join("") || fallback;
  return stripAgentInternalMarkup(text);
}

// Protect fenced/indented/inline code before stripping internal citation tags.
export function stripAgentInternalMarkup(value = "") {
  const source = String(value || "");
  if (!source.includes("<oai-mem-citation>")) return source;
  const parts = [];
  let out = source.replace(/(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`+[^`\n]*?`+)/g, (block) => {
    const idx = parts.push(block) - 1;
    return `\uE002CODE${idx}\uE003`;
  });
  out = out.replace(/\n*<oai-mem-citation>\s*[\s\S]*?<\/oai-mem-citation>\s*/gi, "");
  out = out.replace(/\uE002CODE(\d+)\uE003/g, (_, idx) => parts[Number(idx)] ?? "");
  return out === source ? source : out.trimEnd();
}

const TEXT_PREVIEW_EXTENSION = /(?:\.(?:md|markdown|txt|log(?:\.\d+)?|csv|tsv|jsonl?|ya?ml|toml|ini|xml|html?|css|scss|[cm]?js|tsx?|jsx|py|rb|go|rs|java|kt|c|cpp|h|hpp|sh|bash|zsh|sql|diff|patch)|(?:^|\/)(?:Dockerfile|Makefile))$/i;
const MARKDOWN_EXTENSION = /\.(?:md|markdown)$/i;
const IMAGE_EXTENSION = /\.(?:avif|bmp|gif|jpe?g|png|webp)(?:$|[?#])/i;
const SAFE_DATA_IMAGE = /^data:image\/(?:avif|bmp|gif|jpeg|png|webp);base64,[a-z0-9+/=\s]+$/i;
const CODEX_THREAD_LINK_RE = /^codex:\/\/threads\/([A-Za-z0-9][A-Za-z0-9_-]{7,63})(?:[/?#].*)?$/i;

export function parseCodexThreadLink(href = "") {
  const match = decodeAttribute(href).trim().match(CODEX_THREAD_LINK_RE);
  return match ? match[1] : null;
}

export function splitUserMessageLinks(text = "") {
  const source = String(text || "");
  if (!/codex:\/\/threads\//i.test(source)) return source ? [{ type: "text", value: source }] : [];
  // Scan fenced (```/~~~) and CommonMark backtick-run-length inline code spans so literals stay plain text.
  const segments = [];
  let pos = 0;
  let plainStart = 0;
  const flushPlain = (end) => {
    if (end > plainStart) segments.push({ code: false, value: source.slice(plainStart, end) });
  };
  while (pos < source.length) {
    const ch = source[pos];
    if ((pos === 0 || source[pos - 1] === "\n") && (ch === "`" || ch === "~" || ch === " ")) {
      const fenceMatch = source.slice(pos).match(/^ {0,3}(`{3,}[^`\n]*|~{3,}[^\n]*)(?:\n|$)/);
      if (fenceMatch) {
        const marker = fenceMatch[1].match(/^(`+|~+)/)[1];
        flushPlain(pos);
        const closeRe = new RegExp(`(?:^|\\n) {0,3}${marker[0]}{${marker.length},}[ \\t]*(?=\\n|$)`);
        const afterOpen = pos + fenceMatch[0].length;
        const closeMatch = closeRe.exec(source.slice(afterOpen));
        const end = closeMatch ? afterOpen + closeMatch.index + closeMatch[0].length : source.length;
        segments.push({ code: true, value: source.slice(pos, end) });
        pos = end;
        plainStart = pos;
        continue;
      }
    }
    if (ch === "`") {
      let runEnd = pos;
      while (runEnd < source.length && source[runEnd] === "`") runEnd += 1;
      const tickLen = runEnd - pos;
      let scan = runEnd;
      let closeEnd = -1;
      while (scan < source.length) {
        if (source[scan] === "`") {
          let ce = scan;
          while (ce < source.length && source[ce] === "`") ce += 1;
          if (ce - scan === tickLen) { closeEnd = ce; break; }
          scan = ce;
        } else {
          scan += 1;
        }
      }
      if (closeEnd >= 0) {
        flushPlain(pos);
        segments.push({ code: true, value: source.slice(pos, closeEnd) });
        pos = closeEnd;
        plainStart = pos;
        continue;
      }
      pos = runEnd;
      continue;
    }
    pos += 1;
  }
  flushPlain(source.length);

  const parts = [];
  const pushText = (v) => {
    if (!v) return;
    if (parts.length && parts[parts.length - 1].type === "text") parts[parts.length - 1].value += v;
    else parts.push({ type: "text", value: v });
  };
  // Non-backtracking label class [^\]\[\r\n]+ prevents O(n^2) scans on long runs of '['.
  const pattern = /\[([^\]\[\r\n]+)\]\((codex:\/\/threads\/[A-Za-z0-9][A-Za-z0-9_-]{7,63}(?:[/?#][^)\s]*)?)\)|(^|[\s([>"'])(codex:\/\/threads\/[A-Za-z0-9][A-Za-z0-9_-]{7,63})(?![A-Za-z0-9_-])/gi;
  for (const seg of segments) {
    if (seg.code) { pushText(seg.value); continue; }
    let last = 0;
    let match;
    pattern.lastIndex = 0;
    while ((match = pattern.exec(seg.value))) {
      if (match.index > last) pushText(seg.value.slice(last, match.index));
      if (match[1] && match[2]) {
        const threadId = parseCodexThreadLink(match[2]);
        if (threadId) parts.push({ type: "thread", label: match[1], threadId });
        else pushText(match[0]);
      } else if (match[4]) {
        pushText(match[3] || "");
        const threadId = parseCodexThreadLink(match[4]);
        if (threadId) parts.push({ type: "thread", label: match[4], threadId });
        else pushText(match[4]);
      }
      last = pattern.lastIndex;
    }
    if (last < seg.value.length) pushText(seg.value.slice(last));
  }
  return parts;
}

export function parseFileReference(href = "", { alreadyDecoded = false } = {}) {
  const value = alreadyDecoded ? String(href || "") : decodeAttribute(href);
  if (!value || /^(?:https?:|mailto:|#)/i.test(value)) return null;
  let path = value.replace(/^file:\/\//i, "").replace(/^sandbox:/i, "");
  // Strip leading slash on file:///C:/... Windows drive paths.
  if (/^\/[A-Za-z]:[\\/]/.test(path)) path = path.slice(1);
  const match = path.match(/^([^?#]+?)(?:\?[^#]*)?(?:#[^:]*)?(?::(\d+)(?:-(\d+))?)?$/);
  if (!match) return null;
  const absoluteOrExplicit = /^(?:\/|~\/|~\\|\.{1,2}[\\/]|[A-Za-z]:[\\/])/.test(match[1]);
  if (!absoluteOrExplicit && (/^[a-z][a-z0-9+.-]*:/i.test(match[1]) ||
    (!IMAGE_EXTENSION.test(match[1]) && !TEXT_PREVIEW_EXTENSION.test(match[1])))) return null;
  return {
    path: match[1],
    lineStart: match[2] ? Number(match[2]) : null,
    lineEnd: match[3] ? Number(match[3]) : null,
  };
}

function citationSuffix(reference) {
  if (reference.lineStart == null) return "";
  return `:${reference.lineStart}${reference.lineEnd == null ? "" : `-${reference.lineEnd}`}`;
}

export function isImageReference(value = "") {
  const source = decodeAttribute(value).trim();
  if (SAFE_DATA_IMAGE.test(source) || /^blob:/i.test(source)) return true;
  const reference = parseFileReference(source);
  return IMAGE_EXTENSION.test(reference?.path || source);
}

function webuiBasePath() {
  if (typeof document === "undefined") return "";
  const value = document.querySelector('meta[name="webui-base"]')?.getAttribute("content") || "";
  return /^\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(value) ? value : "";
}

export function localImageUrl(path, cwd = "") {
  const query = new URLSearchParams({ path: String(path || "") });
  if (cwd) query.set("cwd", String(cwd));
  return `${webuiBasePath()}/api/images/local?${query}`;
}

export function localDownloadUrl(path, cwd = "") {
  const query = new URLSearchParams({ path: String(path || "") });
  if (cwd) query.set("cwd", String(cwd));
  return `${webuiBasePath()}/api/files/download?${query}`;
}

function imageSource(source, cwd = "", explicit = false) {
  const value = decodeAttribute(source).trim();
  if (/^https?:\/\//i.test(value) || /^blob:/i.test(value) || SAFE_DATA_IMAGE.test(value)) return value;
  const reference = parseFileReference(value);
  if (!reference || (!explicit && !isImageReference(reference.path))) return null;
  if (/\.svg(?:$|[?#])/i.test(reference.path)) return null;
  return localImageUrl(reference.path, cwd);
}

function imageTitle(source = "") {
  const reference = parseFileReference(source);
  const value = reference?.path || source;
  const name = String(value).split(/[\\/]/).filter(Boolean).at(-1) || "Image";
  try { return decodeURIComponent(name); }
  catch { return name; }
}

export function renderImagePreview(source, { cwd = "", title = "", className = "" } = {}) {
  const src = imageSource(source, cwd, true);
  if (!src) return "";
  const reference = parseFileReference(source);
  const label = title || imageTitle(source);
  return `<button type="button" class="message-image-button${className ? ` ${escapeHtml(className)}` : ""}" data-image-src="${escapeHtml(src)}" data-image-title="${escapeHtml(label)}"${reference ? ` data-image-path="${escapeHtml(reference.path)}"` : ""} aria-label="View image: ${escapeHtml(label)}"><img class="message-image" src="${escapeHtml(src)}" alt="${escapeHtml(title)}" loading="lazy" decoding="async"></button>`;
}

function attributeValue(attributes, name) {
  const match = String(attributes).match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
  return decodeAttribute(match?.[1] ?? match?.[2] ?? match?.[3] ?? "");
}

function parseTagAttributes(rawAttrs = "") {
  const attrs = {};
  const re = /([a-zA-Z_:][\w:.-]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m;
  while ((m = re.exec(rawAttrs))) {
    attrs[m[1].toLowerCase()] = decodeAttribute(m[2] ?? m[3] ?? m[4] ?? "");
  }
  return attrs;
}

function renderImages(html, cwd) {
  return html.replace(/<img\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi, (_, rawAttrs) => {
    const attrs = parseTagAttributes(rawAttrs);
    const source = attrs.src || "";
    const alt = attrs.alt || "";
    return renderImagePreview(source, { cwd, title: alt || imageTitle(source) })
      || `<span class="message-image-unavailable">${escapeHtml(alt || "Image unavailable")}</span>`;
  });
}

function renderLinks(html, cwd) {
  return html.replace(/<a\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/a>/gi, (match, rawAttrs, label) => {
    const attrs = parseTagAttributes(rawAttrs);
    const href = attrs.href || "";
    if (!href) return match;
    const threadId = parseCodexThreadLink(href);
    if (threadId) {
      // Avoid nesting interactive <button class="message-image-button"> inside <a>.
      const safeLabel = label.replace(/<button\b[^>]*class="message-image-button[^"]*"[^>]*>([\s\S]*?)<\/button>/gi, "$1");
      return `<a class="codex-thread-link" href="#codex-thread" data-codex-thread="${escapeHtml(threadId)}">${safeLabel}</a>`;
    }
    const reference = parseFileReference(href, { alreadyDecoded: true });
    if (reference) return renderFileReference(reference, label, cwd);
    if (/^https?:\/\//i.test(href)) {
      const image = isImageReference(href);
      return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer"${image ? ` class="image-citation" data-image-src="${escapeHtml(href)}" data-image-title="${escapeHtml(imageTitle(href))}"` : ""}>${label}</a>`;
    }
    return match;
  });
}

function renderFileReference(reference, label, cwd) {
  const suffix = citationSuffix(reference);
  const image = isImageReference(reference.path);
  if (image) {
    const title = `View ${reference.path}${suffix}`;
    return `<a class="file-citation image-citation" href="#file-reference" data-file-reference="${escapeHtml(reference.path)}" data-image-src="${escapeHtml(localImageUrl(reference.path, cwd))}" data-image-title="${escapeHtml(imageTitle(reference.path))}" data-image-path="${escapeHtml(reference.path)}"${reference.lineStart == null ? "" : ` data-file-line-start="${reference.lineStart}"`}${reference.lineEnd == null ? "" : ` data-file-line-end="${reference.lineEnd}"`} title="${escapeHtml(title)}">${label}</a>`;
  }
  const preview = TEXT_PREVIEW_EXTENSION.test(reference.path);
  const url = escapeHtml(localDownloadUrl(reference.path, cwd));
  const previewAttributes = preview ? ` data-file-preview="${url}"${MARKDOWN_EXTENSION.test(reference.path) ? ' data-file-markdown' : ''}` : "";
  if (reference.lineStart == null) {
    const filename = imageTitle(reference.path);
    return `<a class="file-citation file-download" href="${url}" data-file-download="${escapeHtml(reference.path)}" download="${escapeHtml(filename)}"${previewAttributes} title="${escapeHtml(`${preview ? 'Preview' : 'Download'} ${reference.path}`)}">${label}</a>`;
  }
  const title = `Open ${reference.path}${suffix}`;
  return `<a class="file-citation" href="#file-reference" data-file-reference="${escapeHtml(reference.path)}" data-file-line-start="${reference.lineStart}"${reference.lineEnd == null ? "" : ` data-file-line-end="${reference.lineEnd}"`}${previewAttributes} title="${escapeHtml(title)}">${label}</a>`;
}

function protectLocalProtocolLinks(html) {
  const references = [];
  const replaceHref = (attrs) => attrs.replace(/\bhref=(?:("|')((?:file|sandbox):[^"']+|codex:\/\/threads\/[A-Za-z0-9][A-Za-z0-9_-]{7,63}(?:[/?#][^"']*)?)\1|((?:file|sandbox):[^\s>"']+|codex:\/\/threads\/[A-Za-z0-9][A-Za-z0-9_-]{7,63}(?:[/?#][^\s>"']*)?))/gi, (_, quote, quotedHref, bareHref) => {
    const rawHref = quotedHref ?? bareHref;
    const decodedHref = decodeAttribute(rawHref);
    const q = quote || '"';
    const index = references.push(decodedHref) - 1;
    return `href=${q}#codex-local-reference-${index}${q}`;
  });
  // Restrict replacement strictly to real <a> opening tags so plain prose and escaped &lt;a ...&gt; are never mutated.
  const protectedHtml = html.replace(/<a\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi, (_, attrs) => `<a${replaceHref(attrs)}>`);
  return {
    html: protectedHtml,
    restore(value) {
      return value.replace(/href=("|')#codex-local-reference-(\d+)\1/gi, (match, quote, index) => {
        const href = references[Number(index)];
        return href == null ? match : `href=${quote}${escapeHtml(href)}${quote}`;
      });
    },
  };
}

function protectCodexFileCitations(source, cwd, nonce, protectedBlocks) {
  return source.replace(/:codex-file-citation\{([^}\r\n]*)\}/gi, (directive, attributes) => {
    const path = attributeValue(` ${attributes}`, "path");
    const reference = parseFileReference(path, { alreadyDecoded: true });
    if (!reference) return directive;
    return stash(protectedBlocks, nonce, renderFileReference(reference, escapeHtml(imageTitle(reference.path)), cwd));
  });
}

function candidateSource(value) {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object") return "";
  return candidateSource(value.url || value.path || value.src || value.imageUrl || value.image_url);
}

export function itemImageReferences(item = {}) {
  const references = [];
  const seen = new Set();
  const add = (value, title = "") => {
    const source = candidateSource(value).trim();
    if (!source || seen.has(source)) return;
    seen.add(source);
    references.push({ source, title: title || imageTitle(source) });
  };
  for (const path of item.imagePaths || []) add(path);
  if (/image/i.test(String(item.type || ""))) {
    for (const value of [item.path, item.imagePath, item.src, item.url, item.imageUrl, item.image_url]) add(value, item.alt || item.title || item.name);
  }
  for (const part of Array.isArray(item.content) ? item.content : []) {
    if (!part || typeof part !== "object" || !/image/i.test(String(part.type || ""))) continue;
    for (const value of [part.path, part.imagePath, part.src, part.url, part.imageUrl, part.image_url]) add(value, part.alt || part.altText || part.title || part.name);
  }
  return references;
}

export function renderItemImages(item = {}, { cwd = "", className = "message-image-grid", excludeText = "" } = {}) {
  const images = itemImageReferences(item).filter(image => !excludeText.includes(image.source));
  if (!images.length) return "";
  return `<div class="${escapeHtml(className)}">${images.map(image => renderImagePreview(image.source, { cwd, title: image.title })).join("")}</div>`;
}

export function hasMathSyntax(source = "") {
  const text = String(source || "");
  return /(?:\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|\$\$[\s\S]+?\$\$|(?:^|[^\\\w])\$(?!\d+(?:\.\d+)?(?:\s|$))[^$\n]+?\$(?!\d))/.test(text);
}

const renderFormula = (formula, displayMode, nonce, protectedBlocks) => {
  const trimmed = formula.trim();
  if (!katexEngine) {
    const raw = displayMode ? `$$${trimmed}$$` : `$${trimmed}$`;
    return stash(protectedBlocks, nonce, `<span class="math-pending">${escapeHtml(raw)}</span>`);
  }
  return stash(
    protectedBlocks,
    nonce,
    katexEngine.renderToString(trimmed, { displayMode, throwOnError: false, strict: "ignore", trust: false, maxSize: 20 }),
  );
};

const HIGHLIGHT_KEYWORDS = new Set([
  "as", "async", "await", "break", "case", "catch", "class", "const", "continue",
  "def", "default", "delete", "do", "elif", "else", "enum", "export", "extends",
  "false", "finally", "fn", "for", "foreach", "from", "func", "function", "global",
  "if", "impl", "import", "in", "instanceof", "interface", "is", "lambda", "let",
  "local", "loop", "match", "mod", "mut", "namespace", "new", "nil", "none", "not",
  "null", "or", "package", "pass", "private", "protected", "pub", "public", "raise",
  "readonly", "return", "self", "static", "struct", "super", "switch", "then",
  "this", "throw", "throws", "trait", "true", "try", "type", "typeof", "undefined",
  "use", "using", "var", "void", "while", "with", "yield", "and", "fi", "done",
  "esac", "select", "where", "from", "join", "insert", "update", "into", "values",
  "create", "table", "drop", "alter", "order", "group", "by", "limit", "begin",
  "end", "param", "process", "filter", "True", "False", "None",
]);

function highlightCode(source, rawLang) {
  const lang = (rawLang || "").trim().toLowerCase();
  const clean = source.replace(/\n$/, "");
  if (!lang || lang === "text" || lang === "plain" || lang === "txt" || clean.length > 64000) {
    return escapeHtml(clean);
  }
  if (lang === "diff" || lang === "patch") {
    return clean.split("\n").map(line => {
      const esc = escapeHtml(line);
      if (/^\+(?!\+\+)/.test(line)) return `<span class="tok-add">${esc}</span>`;
      if (/^-(?!--)/.test(line)) return `<span class="tok-del">${esc}</span>`;
      if (/^@@/.test(line)) return `<span class="tok-type">${esc}</span>`;
      return esc;
    }).join("\n");
  }
  const hashComment = /^(?:py|python|sh|bash|zsh|shell|ps1|powershell|pwsh|yaml|yml|toml|ini|r|ruby|rb|perl|pl|dockerfile|makefile|make|cmake)$/.test(lang);
  const slashComment = /^(?:js|javascript|jsx|ts|typescript|tsx|mjs|cjs|java|c|cpp|cc|cxx|h|hpp|cs|csharp|go|golang|rs|rust|kt|kotlin|swift|php|css|scss|less|jsonc)$/.test(lang);
  const sqlComment = lang === "sql";
  const markup = /^(?:html|htm|xml|svg|vue)$/.test(lang);
  if (markup) {
    return clean.replace(/(<!--[\s\S]*?-->)|(<\/?[A-Za-z][A-Za-z0-9:_-]*)|(\s+[A-Za-z_:][A-Za-z0-9:._-]*)(?==)|("[^"]*"|'[^']*')/g, (m, cmt, tag, attr, str) => {
      if (cmt) return `<span class="tok-cmt">${escapeHtml(cmt)}</span>`;
      if (tag) return `<span class="tok-kw">${escapeHtml(tag)}</span>`;
      if (attr) return `<span class="tok-type">${escapeHtml(attr)}</span>`;
      if (str) return `<span class="tok-str">${escapeHtml(str)}</span>`;
      return escapeHtml(m);
    });
  }
  const parts = [];
  if (slashComment) parts.push("(\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/)");
  if (hashComment) parts.push("(#[^\\n]*)");
  if (sqlComment) parts.push("(--[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/)");
  if (!parts.length && lang !== "json") {
    return escapeHtml(clean);
  }
  const commentGroup = parts.length ? parts.join("|") : "(?!)";
  const tokenRe = new RegExp(
    `${commentGroup}|("(?:\\\\.|[^"\\\\\\n])*"|'(?:\\\\.|[^'\\\\\\n])*'|\`(?:\\\\.|[^\`\\\\])*\`)|(\\b0x[0-9a-fA-F_]+\\b|\\b\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?\\b)|(\\$[A-Za-z_][A-Za-z0-9_]*|--[A-Za-z0-9][A-Za-z0-9-]*)|(\\b[A-Za-z_][A-Za-z0-9_]*\\b)`,
    "g",
  );
  let out = "";
  let last = 0;
  let match;
  let commentCapCount = (slashComment ? 1 : 0) + (hashComment ? 1 : 0) + (sqlComment ? 1 : 0);
  while ((match = tokenRe.exec(clean)) !== null) {
    if (match.index > last) out += escapeHtml(clean.slice(last, match.index));
    const tok = match[0];
    let cmtHit = false;
    for (let i = 1; i <= commentCapCount; i++) {
      if (match[i] !== undefined) { cmtHit = true; break; }
    }
    const strTok = match[commentCapCount + 1];
    const numTok = match[commentCapCount + 2];
    const varFlagTok = match[commentCapCount + 3];
    const wordTok = match[commentCapCount + 4];
    if (cmtHit) out += `<span class="tok-cmt">${escapeHtml(tok)}</span>`;
    else if (strTok !== undefined) out += `<span class="tok-str">${escapeHtml(tok)}</span>`;
    else if (numTok !== undefined) out += `<span class="tok-num">${escapeHtml(tok)}</span>`;
    else if (varFlagTok !== undefined) out += `<span class="tok-type">${escapeHtml(tok)}</span>`;
    else if (wordTok !== undefined) {
      if (HIGHLIGHT_KEYWORDS.has(wordTok)) out += `<span class="tok-kw">${escapeHtml(tok)}</span>`;
      else if (clean[tokenRe.lastIndex] === "(") out += `<span class="tok-fn">${escapeHtml(tok)}</span>`;
      else if (/^[A-Z][A-Za-z0-9_]*$/.test(wordTok) && wordTok.length > 1) out += `<span class="tok-type">${escapeHtml(tok)}</span>`;
      else out += escapeHtml(tok);
    } else {
      out += escapeHtml(tok);
    }
    last = tokenRe.lastIndex;
  }
  if (last < clean.length) out += escapeHtml(clean.slice(last));
  return out;
}

function renderCodeBlock(lang, code) {
  const rawLang = (lang || "").trim().split(/\s+/)[0] || "";
  const safeLang = escapeHtml(rawLang || "text");
  const showLang = rawLang && rawLang.toLowerCase() !== "text";
  const langAttr = showLang ? ` data-lang="${safeLang}"` : "";
  const highlighted = highlightCode(code, rawLang);
  const wrapIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18"/><path d="M3 12h15a3 3 0 1 1 0 6h-4"/><path d="m16 16-2 2 2 2"/><path d="M3 18h7"/></svg>';
  return `<pre class="code-block"${langAttr}><span class="code-block-head" data-i18n-ignore><span class="code-block-lang">${showLang ? safeLang : ""}</span><span class="code-block-actions"><button type="button" class="code-wrap-button" data-wrap-code data-i18n-ui aria-label="Wrap lines" title="Wrap lines" aria-pressed="false">${wrapIcon}</button><button type="button" class="code-copy-button" data-copy-code data-i18n-ui aria-label="Copy">Copy</button></span></span><code class="language-${safeLang}">${highlighted}</code></pre>`;
}

// Protect fenced (```/~~~, including info strings and unclosed trailing fences),
// 4-space indented code blocks, and multi-backtick inline code spans before math parsing.
function renderMath(source, nonce, protectedBlocks = []) {
  let text = String(source || "");
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const out = [];
  let inFence = null;
  let fenceLang = "";
  let fenceLines = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!inFence) {
      const open = line.match(/^ {0,3}(`{3,})([^`]*)$/) || line.match(/^ {0,3}(~{3,})(.*)$/);
      if (open) {
        inFence = open[1];
        fenceLang = open[2] || "";
        fenceLines = [];
        continue;
      }
      if (/^(?: {4}|\t)\S/.test(line) && (i === 0 || lines[i - 1].trim() === "")) {
        const block = [line.replace(/^(?: {4}|\t)/, "")];
        while (i + 1 < lines.length && (lines[i + 1].trim() === "" || /^(?: {4}|\t)/.test(lines[i + 1]))) {
          i += 1;
          block.push(lines[i].replace(/^(?: {4}|\t)/, ""));
        }
        while (block.length && block.at(-1).trim() === "") block.pop();
        out.push(stash(protectedBlocks, nonce, renderCodeBlock("text", block.join("\n"))));
        continue;
      }
      out.push(line);
    } else {
      const closeRe = new RegExp(`^ {0,3}${inFence[0]}{${inFence.length},}\\s*$`);
      if (closeRe.test(line)) {
        out.push(stash(protectedBlocks, nonce, renderCodeBlock(fenceLang, fenceLines.join("\n"))));
        inFence = null;
        fenceLang = "";
        fenceLines = [];
      } else {
        fenceLines.push(line);
      }
    }
  }
  if (inFence) {
    out.push(stash(protectedBlocks, nonce, renderCodeBlock(fenceLang, fenceLines.join("\n"))));
  }
  text = out.join("\n");
  text = text.replace(/(`+)([^`\n]+?)\1/g, (_, _ticks, code) => stash(protectedBlocks, nonce, `<code>${escapeHtml(code)}</code>`));
  text = text.replace(/(?<!\\)\\\[([\s\S]+?)\\\]/g, (match, formula) => (formula.trim() ? renderFormula(formula, true, nonce, protectedBlocks) : match));
  text = text.replace(/(?<!\\)\\\(([\s\S]+?)\\\)/g, (match, formula) => (formula.trim() ? renderFormula(formula, false, nonce, protectedBlocks) : match));
  text = text.replace(/\$\$([\s\S]+?)\$\$/g, (_, formula) => renderFormula(formula, true, nonce, protectedBlocks));
  text = text.replace(/(^|[^\\\w])\$([^$\n]+?)\$(?!\d)/g, (whole, prefix, formula) => {
    const trimmed = formula.trim();
    if (/^\d+(?:\.\d+)?(?:\s|$)/.test(trimmed)) return whole;
    // Skip shell-like variable pairs such as "$HOME and $USER".
    if (/^[A-Z_][A-Z0-9_]*\s/.test(trimmed) || /\s[A-Z_][A-Z0-9_]*$/.test(trimmed) || /^[A-Z_][A-Z0-9_]*$/.test(trimmed)) {
      if (!/[\\^_{}=+\-*/()]/.test(trimmed)) return whole;
    }
    return prefix + renderFormula(formula, false, nonce, protectedBlocks);
  });
  return { text, protectedBlocks };
}

const CJK_CHAR = /[\u2E80-\u303F\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFFEF]/;
const CJK_PAD_BEFORE = "\u200B\u2009";
const CJK_PAD_AFTER = "\u2009\u200B";
const CJK_SENTINELS = /\u200B\u2009|\u2009\u200B/g;
const stripCjkSentinels = (html = "") => html.replace(CJK_SENTINELS, "");

function padCjkEmphasis(source = "") {
  return source.replace(/(?<!\*)\*\*(?!\*)[^\n]+?(?<!\*)\*\*/g, (span, offset, whole) => {
    const prev = offset > 0 ? whole[offset - 1] : "";
    const next = offset + span.length < whole.length ? whole[offset + span.length] : "";
    const padBefore = Boolean(prev) && !/\s/.test(prev) && CJK_CHAR.test(prev);
    const padAfter = Boolean(next) && !/\s/.test(next) && CJK_CHAR.test(next);
    if (!padBefore && !padAfter) return span;
    return `${padBefore ? CJK_PAD_BEFORE : ""}${span}${padAfter ? CJK_PAD_AFTER : ""}`;
  });
}

const SANITIZE_OPTIONS = {
  ADD_ATTR: ["target", "rel"],
  FORBID_TAGS: ["style", "script", "iframe", "object", "embed", "form", "input", "button", "textarea", "select", "base", "meta", "link", "svg", "math"],
  FORBID_ATTR: ["id", "name"],
  ALLOW_DATA_ATTR: false,
};

let customPurify = null;
export function setDomPurify(purify) {
  if (purify && typeof purify.sanitize === "function") customPurify = purify;
}
let cachedPurify = null;
function getDomPurify() {
  if (customPurify) return customPurify;
  if (cachedPurify) return cachedPurify;
  if (typeof createDOMPurify?.sanitize === "function") {
    cachedPurify = createDOMPurify;
    return cachedPurify;
  }
  if (typeof window !== "undefined") {
    if (typeof createDOMPurify === "function") {
      cachedPurify = createDOMPurify(window);
      return cachedPurify;
    }
    if (typeof globalThis.DOMPurify?.sanitize === "function") {
      cachedPurify = globalThis.DOMPurify;
      return cachedPurify;
    }
  }
  return null;
}

function sanitizeHtml(html) {
  const purify = getDomPurify();
  if (purify) return purify.sanitize(html, SANITIZE_OPTIONS);
  // Fail closed when DOMPurify is unavailable (e.g. non-DOM runtimes).
  return escapeHtml(String(html || ""));
}

function sanitizeMarkdownToHtml(html, options) {
  const purify = getDomPurify();
  if (!purify) return escapeHtml(String(html || ""));
  const frag = purify.sanitize(html, { ...options, RETURN_DOM_FRAGMENT: true });
  if (!frag || typeof frag.querySelectorAll !== "function" || !frag.ownerDocument) {
    return escapeHtml(String(html || ""));
  }
  for (const el of [...frag.querySelectorAll("[type],[disabled],[checked]")]) {
    if (el.tagName !== "INPUT") {
      el.removeAttribute("type");
      el.removeAttribute("disabled");
      el.removeAttribute("checked");
    }
  }
  for (const input of [...frag.querySelectorAll("input")]) {
    const parent = input.parentElement;
    const isLeading = parent?.firstElementChild === input && (!input.previousSibling || !String(input.previousSibling.textContent || "").trim());
    const inTaskLi = isLeading && (parent?.tagName === "LI" || (parent?.tagName === "P" && parent.parentElement?.tagName === "LI" && parent.parentElement.firstElementChild === parent));
    const isCheckbox = (input.getAttribute("type") || "").toLowerCase() === "checkbox";
    if (!inTaskLi || !isCheckbox) {
      input.remove();
      continue;
    }
    const rawChecked = input.getAttribute("checked");
    const isChecked = input.hasAttribute("checked") && String(rawChecked || "").toLowerCase() !== "false";
    for (const attr of [...input.attributes]) input.removeAttribute(attr.name);
    input.setAttribute("type", "checkbox");
    input.setAttribute("class", "task-list-checkbox");
    input.setAttribute("disabled", "");
    if (isChecked) input.setAttribute("checked", "");
  }
  for (const table of [...frag.querySelectorAll("table")]) {
    if (table.parentElement?.classList?.contains("table-scroll")) continue;
    if (table.parentElement?.closest?.("table")) continue;
    const wrapper = frag.ownerDocument.createElement("div");
    wrapper.className = "table-scroll";
    table.parentNode?.insertBefore(wrapper, table);
    wrapper.appendChild(table);
  }
  const container = frag.ownerDocument.createElement("div");
  container.appendChild(frag);
  return container.innerHTML;
}
export function renderAssistantMarkdown(source = "", { cwd = "" } = {}) {
  const stripped = stripAgentInternalMarkup(source);
  const nonce = makeStashNonce(stripped);
  const protectedBlocks = [];
  const { text: protectedText } = renderMath(stripped, nonce, protectedBlocks);
  const text = protectCodexFileCitations(padCjkEmphasis(protectedText), cwd, nonce, protectedBlocks);
  let html = md.parse(text, { async: false });
  const localLinks = protectLocalProtocolLinks(html);
  const assistantOpts = {
    ...SANITIZE_OPTIONS,
    ADD_ATTR: [...SANITIZE_OPTIONS.ADD_ATTR, "type", "disabled", "checked"],
    FORBID_TAGS: SANITIZE_OPTIONS.FORBID_TAGS.filter((tag) => tag !== "input"),
  };
  html = localLinks.restore(sanitizeMarkdownToHtml(localLinks.html, assistantOpts));
  // Transform untrusted Markdown images/links BEFORE restoring stashed code/KaTeX/citations
  // so renderLinks/renderImages never re-process already-rendered HTML or code blocks.
  html = renderLinks(renderImages(html, cwd), cwd);
  // Avoid invalid <p><pre>...</pre></p> nesting for stashed block code elements.
  html = html.replace(new RegExp(`<p>\\s*(\\uE000${nonce}_(\\d+)\\uE001)\\s*</p>`, "g"), (whole, token, index) => (
    /^<pre class="code-block"(?:\s|>)/.test(protectedBlocks[Number(index)] || "") ? token : whole
  ));
  html = html.replace(new RegExp(`\\uE000${nonce}_(\\d+)\\uE001`, "g"), (_, index) => protectedBlocks[Number(index)] || "");
  return stripCjkSentinels(html);
}

export function renderFileMarkdown(source) {
  const html = fileMd.parse(source, { async: false });
  return sanitizeMarkdownToHtml(html, {
    ALLOWED_TAGS: ["a", "blockquote", "br", "code", "del", "em", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "input", "li", "ol", "p", "pre", "strong", "table", "tbody", "td", "th", "thead", "tr", "ul"],
    ALLOWED_ATTR: ["href", "title", "start", "type", "disabled", "checked"],
    ADD_URI_SAFE_ATTR: ["type"],
    ALLOWED_URI_REGEXP: /^(?:https?:\/\/|mailto:)/i,
    ALLOW_ARIA_ATTR: false,
    ALLOW_DATA_ATTR: false,
  });
}

// Split highlighted HTML across newlines while keeping open <span> tags balanced per line.
export function highlightCodeLines(source, rawLang) {
  const html = highlightCode(source, rawLang);
  const lines = [];
  const openTags = [];
  let current = "";
  const tokenRe = /(<span\b[^>]*>|<\/span>|\n)/g;
  let last = 0;
  let match;
  while ((match = tokenRe.exec(html)) !== null) {
    if (match.index > last) current += html.slice(last, match.index);
    const tok = match[0];
    if (tok === "\n") {
      current += "</span>".repeat(openTags.length);
      lines.push(current);
      current = openTags.join("");
    } else if (tok === "</span>") {
      openTags.pop();
      current += tok;
    } else {
      openTags.push(tok);
      current += tok;
    }
    last = tokenRe.lastIndex;
  }
  if (last < html.length) current += html.slice(last);
  current += "</span>".repeat(openTags.length);
  lines.push(current);
  return lines;
}

// Split markdown into completed leading blocks + active trailing block outside fences/math/lists.
export function splitStableMarkdownPrefix(source = "") {
  const normalized = String(source || "").replace(/\r\n/g, "\n");
  // Fall back to full parse if document contains reference-style link definitions.
  if (normalized.length < 600 || /^ {0,3}\[[^\]]+\]:\s+\S/m.test(normalized)) {
    return { prefix: "", tail: normalized };
  }
  const lines = normalized.split("\n");
  const isBullet = (s) => /^ {0,3}[-+*]\s+/.test(s);
  const isOrdered = (s) => /^ {0,3}\d+[.)]\s+/.test(s);
  let inFence = null;
  let inDisplayMath = false;
  let blockHead = "";
  let lastBreakIdx = -1;
  for (let i = 0; i < lines.length - 1; i += 1) {
    const line = lines[i];
    if (inFence) {
      const close = line.match(/^ {0,3}(`{3,}|~{3,})\s*$/);
      if (close && close[1][0] === inFence[0] && close[1].length >= inFence.length) {
        inFence = null;
        blockHead = "";
      }
      continue;
    }
    // CommonMark: backtick fence info strings cannot contain backticks (prevents ```inline``` false opens).
    const openFence = line.match(/^ {0,3}(`{3,}[^`]*|~{3,}.*)$/);
    if (openFence) {
      inFence = openFence[1].match(/^(`+|~+)/)[1];
      continue;
    }
    if (/^\s*\$\$\s*$/.test(line)) { inDisplayMath = !inDisplayMath; continue; }
    if (/^\s*\\\[\s*$/.test(line)) { inDisplayMath = true; continue; }
    if (/^\s*\\\]\s*$/.test(line)) { inDisplayMath = false; continue; }
    if (line.trim() !== "") {
      if (!blockHead && !/^(?: {2,}|\t)/.test(line)) blockHead = line;
      continue;
    }
    if (!inDisplayMath) {
      // Only break before a non-indented continuation block and avoid splitting loose lists.
      const next = lines[i + 1] || "";
      const sameList = (isBullet(blockHead) && isBullet(next)) || (isOrdered(blockHead) && isOrdered(next));
      if (next && !/^(?: {2,}|\t)/.test(next) && !sameList) lastBreakIdx = i;
      if (next && !/^(?: {2,}|\t)/.test(next)) blockHead = "";
    }
  }
  if (lastBreakIdx < 2) return { prefix: "", tail: normalized };
  return {
    prefix: lines.slice(0, lastBreakIdx + 1).join("\n"),
    tail: lines.slice(lastBreakIdx + 1).join("\n"),
  };
}

export { escapeHtml, highlightCode };
