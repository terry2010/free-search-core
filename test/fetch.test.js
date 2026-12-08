// fetchPage + extractContent — offline against a local HTTP server.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { fetchPage, extractContent, decodeEntities } from "../lib/fetch.js";

// ---------- extraction units ----------

test("extractContent: script/style/comments stripped, headings and lists markdownified", () => {
  const html = `<html><head><style>body{x}</style><script>evil()</script></head><body>
    <h1>Title</h1><p>para one</p><ul><li>first</li><li>second</li></ul><!-- secret --></body></html>`;
  const out = extractContent(html);
  assert.match(out, /^# Title/);
  assert.match(out, /- first/);
  assert.ok(!out.includes("evil") && !out.includes("secret") && !out.includes("body{"));
});

test("extractContent: prefers main/article region over nav chrome", () => {
  const html = `<html><body><nav>navigation junk</nav><main><p>real content here</p></main></body></html>`;
  const out = extractContent(html);
  assert.match(out, /real content here/);
  assert.ok(!out.includes("navigation junk"));
});

test("extractContent: markdown links preserved, javascript/mailto hrefs flattened", () => {
  const html = `<p><a href="https://example.com/x">good link</a> <a href="javascript:void(0)">bad</a> <a href="#frag">anchor</a></p>`;
  const out = extractContent(html);
  assert.match(out, /\[good link\]\(https:\/\/example\.com\/x\)/);
  assert.match(out, /bad/);
  assert.ok(!out.includes("javascript:"));
});

test("extractContent: text format drops markdown syntax", () => {
  const html = `<h2>Head</h2><p><a href="https://x.com">linktext</a></p>`;
  const out = extractContent(html, { format: "text" });
  assert.ok(!out.includes("##") && !out.includes("]("));
  assert.match(out, /linktext/);
});

test("decodeEntities: named, decimal, hex entities", () => {
  assert.equal(decodeEntities("a &amp; b &lt; c &#65; &#x42; &nbsp;"), "a & b < c A B  ");
  assert.equal(decodeEntities("&notanentity"), "&notanentity");
});

test("extractContent: entity decoding in content flow", () => {
  const out = extractContent("<p>AT&amp;T &mdash; 5 &gt; 3</p>");
  assert.match(out, /AT&T — 5 > 3/);
});

// ---------- fetchPage integration ----------

let server, base;
before(async () => {
  server = http.createServer((req, res) => {
    if (req.url === "/html") {
      res.setHeader("content-type", "text/html; charset=utf-8").end(`<html><body><main><h1>Doc Page</h1><p>useful body text</p></main></body></html>`);
    } else if (req.url === "/plain") {
      res.setHeader("content-type", "text/plain").end("plain text payload");
    } else if (req.url === "/json") {
      res.setHeader("content-type", "application/json").end('{"a":1}');
    } else if (req.url === "/empty") {
      res.setHeader("content-type", "text/html").end("<html><body><script>onlyjs()</script></body></html>");
    } else if (req.url === "/big") {
      res.setHeader("content-type", "text/html").end(`<html><body><p>${"word ".repeat(20000)}</p></body></html>`);
    } else if (req.url === "/404") {
      res.statusCode = 404;
      res.end("nope");
    } else if (req.url === "/redirect") {
      res.writeHead(302, { location: "/html" }).end();
    } else {
      res.statusCode = 500;
      res.end();
    }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test("fetchPage: html page extracts main content with metadata", async () => {
  const page = await fetchPage({ url: `${base}/html` });
  assert.match(page.text, /# Doc Page/);
  assert.match(page.text, /useful body text/);
  assert.equal(page.truncated, false);
  assert.ok(page.chars > 0);
  assert.match(page.contentType, /text\/html/);
});

test("fetchPage: plain text and json passthrough", async () => {
  const plain = await fetchPage({ url: `${base}/plain` });
  assert.equal(plain.text, "plain text payload");
  const json = await fetchPage({ url: `${base}/json` });
  assert.equal(json.text, '{"a":1}');
});

test("fetchPage: redirects followed, finalUrl reported", async () => {
  const page = await fetchPage({ url: `${base}/redirect` });
  assert.match(page.text, /Doc Page/);
  assert.match(page.finalUrl, /\/html$/);
});

test("fetchPage: empty extraction throws meaningful error", async () => {
  await assert.rejects(fetchPage({ url: `${base}/empty` }), /empty content/);
});

test("fetchPage: HTTP error status throws", async () => {
  await assert.rejects(fetchPage({ url: `${base}/404` }), /HTTP 404/);
});

test("fetchPage: truncation caps at maxChars with flag", async () => {
  const page = await fetchPage({ url: `${base}/big`, maxChars: 500 });
  assert.equal(page.truncated, true);
  assert.equal(page.chars, 500);
});

test("fetchPage: rejects non-http urls and missing scheme", async () => {
  await assert.rejects(fetchPage({ url: "ftp://x.com" }), /http/);
  await assert.rejects(fetchPage({ url: "not-a-url" }), /http/);
});

test("fetchPage: fetchImpl injection works offline-deterministic", async () => {
  const fake = async () => ({
    ok: true,
    url: "https://injected.test/",
    headers: { get: () => "text/html" },
    text: async () => "<main><p>injected content</p></main>",
  });
  const page = await fetchPage({ url: "https://injected.test/", fetchImpl: fake });
  assert.match(page.text, /injected content/);
});
