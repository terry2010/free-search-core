// Keyless web page fetching: grab a URL and return clean, LLM-digestible text.
// Zero dependencies — readability-lite extraction tuned for documentation,
// blogs and news. JS-rendered pages are out of scope by design.
import { proxyFetch } from "./proxy_fetch.js";

const DEFAULT_MAX_CHARS = 20000;
const DEFAULT_TIMEOUT_MS = 15000;
const USER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

const ENTITY_MAP = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
  ndash: "–", mdash: "—", hellip: "…", lsquo: "'", rsquo: "'", ldquo: '"', rdquo: '"',
  copy: "©", reg: "®", trade: "™", deg: "°", middot: "·", laquo: "«", raquo: "»",
};

export function decodeEntities(text) {
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (m, entity) => {
    if (entity[0] === "#") {
      const code = entity[1] === "x" || entity[1] === "X" ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
      if (Number.isFinite(code) && code > 0 && code < 0x110000) {
        try { return String.fromCodePoint(code); } catch { return m; }
      }
      return m;
    }
    return ENTITY_MAP[entity] ?? m;
  });
}

/** Extract readable text/markdown from HTML. Pure string surgery — no DOM. */
export function extractContent(html, { format = "markdown" } = {}) {
  let doc = html
    .replace(/<script[\s\S]*?<\/script\s*>/gi, " ")
    .replace(/<style[\s\S]*?<\/style\s*>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript\s*>/gi, " ")
    .replace(/<template[\s\S]*?<\/template\s*>/gi, " ")
    .replace(/<iframe[\s\S]*?<\/iframe\s*>/gi, " ")
    .replace(/<svg[\s\S]*?<\/svg\s*>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ");

  // prefer main/article regions when present — they hold the content in most docs/blogs
  const mainMatch = /<main[^>]*>([\s\S]*?)<\/main\s*>/i.exec(doc)
    ?? /<article[^>]*>([\s\S]*?)<\/article\s*>/i.exec(doc)
    ?? /<div[^>]*(?:role|id|class)=["'][^"']*(?:main|article|content|post)[^"']*["'][^>]*>([\s\S]*)<\/div>\s*<\/body>/i.exec(doc);
  if (mainMatch) doc = mainMatch[1];
  const bodyMatch = /<body[^>]*>([\s\S]*?)<\/body\s*>/i.exec(doc);
  if (!mainMatch && bodyMatch) doc = bodyMatch[1];

  if (format === "markdown") {
    doc = doc
      .replace(/<h1[^>]*>([\s\S]*?)<\/h1\s*>/gi, "\n\n# $1\n\n")
      .replace(/<h2[^>]*>([\s\S]*?)<\/h2\s*>/gi, "\n\n## $1\n\n")
      .replace(/<h3[^>]*>([\s\S]*?)<\/h3\s*>/gi, "\n\n### $1\n\n")
      .replace(/<h4[^>]*>([\s\S]*?)<\/h4\s*>/gi, "\n\n#### $1\n\n")
      .replace(/<h[56][^>]*>([\s\S]*?)<\/h[56]\s*>/gi, "\n\n##### $1\n\n")
      .replace(/<li[^>]*>([\s\S]*?)<\/li\s*>/gi, "\n- $1")
      .replace(/<a [^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a\s*>/gi, (m, href, text) => {
        const t = text.replace(/<[^>]+>/g, "").trim();
        if (!t) return " ";
        if (/^(#|javascript:|mailto:)/i.test(href)) return t;
        return `[${t}](${href})`;
      });
  }

  // block-level tags become line breaks; everything else just dissolves
  doc = doc
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|section|article|header|footer|aside|nav|main|ul|ol|dl|table|tr|blockquote|pre|figure|form|h[1-6])\s*>/gi, "\n")
    .replace(/<(p|div|section|article|ul|ol|table|tr|blockquote|pre|figure)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, "");

  doc = decodeEntities(doc);

  // whitespace normalization: trim lines, collapse blank runs, drop junky leftovers
  const lines = doc
    .split("\n")
    .map((l) => l.replace(/[ \t]+/g, " ").trim())
    .filter((l) => l.length > 0);
  const out = [];
  let blanks = 0;
  for (const l of doc.split("\n").map((x) => x.replace(/[ \t]+/g, " ").trimEnd())) {
    if (l.trim() === "") {
      blanks += 1;
      if (blanks <= 1 && out.length) out.push("");
      continue;
    }
    blanks = 0;
    out.push(l.trim());
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim() || lines.join("\n");
}

/**
 * Fetch a web page and extract its content.
 * Returns { url, finalUrl, contentType, format, chars, truncated, text }.
 * Throws on network/HTTP errors with a short reason — callers format for users.
 */
export async function fetchPage({ url, maxChars = DEFAULT_MAX_CHARS, timeoutMs = DEFAULT_TIMEOUT_MS, format = "markdown", fetchImpl } = {}) {
  if (typeof url !== "string" || !/^https?:\/\//i.test(url.trim())) {
    throw new Error("url must start with http:// or https://");
  }
  const target = url.trim();
  const doFetch = fetchImpl ?? ((u, init) => proxyFetch(u, init));
  const started = Date.now();
  let res;
  try {
    res = await doFetch(target, {
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        "user-agent": USER_AGENT,
        accept: "text/html,application/xhtml+xml,text/plain,application/json;q=0.9,*/*;q=0.5",
        "accept-language": "en-US,en;q=0.9",
      },
    });
  } catch (e) {
    // undici network errors carry the real reason in .cause ("fetch failed" alone is useless);
    // unwrap the deepest cause chain so operators see e.g. "Connect Timeout Error (host:443)".
    let root = e;
    while (root?.cause) root = root.cause;
    const detail = root !== e && root?.message ? root.message : e?.message ?? String(e);
    throw new Error(detail);
  }
  if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText || ""}`.trim());
  const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
  const raw = await res.text();

  let text;
  if (contentType.includes("html") || (!contentType && raw.trimStart().startsWith("<"))) {
    text = extractContent(raw, { format });
  } else {
    // plain text / json / markdown etc: passthrough, just normalized
    text = raw.replace(/\r\n/g, "\n").trim();
  }
  if (!text) throw new Error("empty content (page may be JS-rendered or bot-walled)");

  const truncated = text.length > maxChars;
  if (truncated) text = text.slice(0, maxChars);
  return {
    url: target,
    finalUrl: res.url ?? target,
    contentType: contentType.split(";")[0] || "unknown",
    format,
    chars: text.length,
    truncated,
    ms: Date.now() - started,
    text,
  };
}
