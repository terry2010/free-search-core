// Family CLI (runCli) + MCP server (createMcpServer) contract tests — fully
// offline in-process via injected scheduler/config/output capture.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { runCli } from "../lib/cli.js";
import { createMcpServer } from "../lib/mcp-server.js";

const fakeScheduler = () => ({
  status() {
    return [
      { id: "bing", usable: true, keyless: true },
      { id: "ddg", usable: false, keyless: true, cooling: true },
    ];
  },
  async testEngine(id) {
    if (id === "bing") return { engine: id, ok: true, count: 3, ms: 42 };
    return { engine: id, ok: false, error: "0 results (empty response)", ms: 7 };
  },
  async search({ query, engine }) {
    if (engine === "bad") throw new Error("boom");
    return { engine: engine ?? "bing", sources: [{ title: `${query} t`, url: "https://example.com", snippet: "sn" }] };
  },
  async searchAll() {
    return { results: [{ title: "t", url: "https://example.com", hits: 2, engines: ["bing", "exa"] }], byEngine: [{ id: "bing", ok: true, count: 1 }, { id: "ddg", ok: false, error: "x" }] };
  },
});

const capture = () => {
  const lines = [];
  return { lines, log: (m) => lines.push(m), err: (m) => lines.push(`ERR:${m}`), text: () => lines.join("\n") };
};

// ---------- MCP server ----------

test("MCP initialize carries injected serverInfo identity", async () => {
  const s = createMcpServer({ scheduler: fakeScheduler(), cfg: {}, serverInfo: { name: "websearch", version: "9.9.9" } });
  const writes = [];
  await s.handle({ id: 1, method: "initialize" }, (o) => writes.push(o));
  assert.equal(writes[0].result.serverInfo.name, "websearch");
  assert.equal(writes[0].result.serverInfo.version, "9.9.9");
  assert.ok(writes[0].result.protocolVersion);
});

test("MCP initialize defaults identity when serverInfo omitted", async () => {
  const s = createMcpServer({ scheduler: fakeScheduler(), cfg: {} });
  const writes = [];
  await s.handle({ id: 1, method: "initialize" }, (o) => writes.push(o));
  assert.equal(writes[0].result.serverInfo.name, "free-search");
});

test("MCP initialize ships non-empty instructions cheatsheet (discovery weapon)", async () => {
  const s = createMcpServer({ scheduler: fakeScheduler(), cfg: {} });
  const writes = [];
  await s.handle({ id: 1, method: "initialize" }, (o) => writes.push(o));
  const instr = writes[0].result.instructions;
  assert.ok(typeof instr === "string" && instr.length > 50, `instructions missing/thin: ${String(instr).slice(0, 80)}`);
  assert.match(instr, /free_search|search/i, "instructions should reference the search tool");
});

test("MCP tools/list exposes free_search + free_search_test", async () => {
  const s = createMcpServer({ scheduler: fakeScheduler(), cfg: {} });
  const writes = [];
  await s.handle({ id: 2, method: "tools/list" }, (o) => writes.push(o));
  const [tool, fetchTool, probe] = writes[0].result.tools;
  assert.equal(tool.name, "free_search");
  assert.deepEqual(tool.inputSchema.required, ["query"]);
  assert.equal(fetchTool.name, "free_fetch");
  assert.deepEqual(fetchTool.inputSchema.required, ["url"]);
  assert.equal(probe.name, "free_search_test");
  assert.ok(probe.inputSchema.properties.engine);
});

test("MCP tools/list marks every tool anthropic/alwaysLoad (deferred-tools cure)", async () => {
  const s = createMcpServer({ scheduler: fakeScheduler(), cfg: {} });
  const writes = [];
  await s.handle({ id: 2, method: "tools/list" }, (o) => writes.push(o));
  for (const t of writes[0].result.tools) {
    assert.equal(t._meta?.["anthropic/alwaysLoad"], true, `${t.name} missing alwaysLoad _meta — discovery regression!`);
  }
});

test("MCP tools/call: search, fan-out, validation, errors, unknown tool/method, ping, notifications", async () => {
  const s = createMcpServer({ scheduler: fakeScheduler(), cfg: {} });
  const writes = [];
  const w = (o) => writes.push(o);
  await s.handle({ id: 3, method: "tools/call", params: { name: "free_search", arguments: { query: "q" } } }, w);
  assert.match(writes.at(-1).result.content[0].text, /example\.com/);
  await s.handle({ id: 4, method: "tools/call", params: { name: "free_search", arguments: { query: "q", engine: "all" } } }, w);
  assert.match(writes.at(-1).result.content[0].text, /Fan-out/);
  await s.handle({ id: 5, method: "tools/call", params: { name: "free_search", arguments: { query: "" } } }, w);
  assert.equal(writes.at(-1).result.isError, true);
  await s.handle({ id: 6, method: "tools/call", params: { name: "free_search", arguments: { query: "q", engine: "bad" } } }, w);
  assert.equal(writes.at(-1).result.isError, true);
  await s.handle({ id: 7, method: "tools/call", params: { name: "nope", arguments: {} } }, w);
  assert.equal(writes.at(-1).error.code, -32602);
  await s.handle({ id: 8, method: "unknown/method" }, w);
  assert.equal(writes.at(-1).error.code, -32601);
  await s.handle({ id: 9, method: "ping" }, w);
  assert.deepEqual(writes.at(-1).result, {});
  const n = writes.length;
  await s.handle({ method: "notifications/initialized" }, w);
  assert.equal(writes.length, n);
});

test("MCP free_search_test probe: pinned and chain-wide", async () => {
  const s = createMcpServer({ scheduler: fakeScheduler(), cfg: {} });
  const writes = [];
  const w = (o) => writes.push(o);
  await s.handle({ id: 20, method: "tools/call", params: { name: "free_search_test", arguments: { engine: "bing" } } }, w);
  assert.match(writes.at(-1).result.content[0].text, /bing: ok · 3 result/);
  await s.handle({ id: 21, method: "tools/call", params: { name: "free_search_test", arguments: {} } }, w);
  const wide = writes.at(-1).result.content[0].text;
  assert.match(wide, /bing: ok/);
  assert.match(wide, /Inactive:/);
  assert.match(wide, /ddg: cooling down/);
});

test("MCP probe catches scheduler explosions", async () => {
  const exploding = { status() { throw new Error("status boom"); } };
  const s = createMcpServer({ scheduler: exploding, cfg: {} });
  const writes = [];
  await s.handle({ id: 30, method: "tools/call", params: { name: "free_search_test", arguments: {} } }, (o) => writes.push(o));
  assert.equal(writes[0].result.isError, true);
  assert.match(writes[0].result.content[0].text, /probe failed: status boom/);
});

test("MCP serve() roundtrip over pipes, garbage lines skipped", async () => {
  const input = new PassThrough(), output = new PassThrough();
  const s = createMcpServer({ scheduler: fakeScheduler(), cfg: {} });
  const chunks = [];
  output.on("data", (c) => chunks.push(c));
  const serving = s.serve(input, output);
  input.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }) + "\n");
  input.write("garbage not json\n");
  input.write("\n");
  input.end(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) + "\n");
  await serving;
  const msgs = Buffer.concat(chunks).toString().trim().split("\n").map(JSON.parse);
  assert.equal(msgs.length, 2);
  assert.equal(msgs[1].result.tools[0].name, "free_search");
});

// ---------- CLI ----------

test("CLI help: progname interpolates, exits 0 for --help and bare invocation", async () => {
  const c = capture();
  assert.equal(await runCli(["--help"], { progname: "websearch", scheduler: fakeScheduler(), cfg: {}, log: c.log, errorLog: c.err }), 0);
  assert.match(c.text(), /websearch "query"/);
  assert.match(c.text(), /websearch --mcp/);
  const c2 = capture();
  assert.equal(await runCli([], { progname: "x", scheduler: fakeScheduler(), cfg: {}, log: c2.log, errorLog: c2.err }), 0);
  assert.match(c2.text(), /Usage/);
});

test("CLI --engines lists engine ids", async () => {
  const c = capture();
  assert.equal(await runCli(["--engines"], { progname: "x", scheduler: fakeScheduler(), cfg: {}, log: c.log, errorLog: c.err }), 0);
  assert.match(c.text(), /bing/);
});

test("CLI fallback search prints results", async () => {
  const c = capture();
  const rc = await runCli(["opencode"], { progname: "x", scheduler: fakeScheduler(), cfg: {}, log: c.log, errorLog: c.err });
  assert.equal(rc, 0);
  assert.match(c.text(), /Engine: /);
  assert.match(c.text(), /example\.com/);
});

test("CLI --all fan-out prints merged results and per-engine breakdown", async () => {
  const c = capture();
  await runCli(["opencode", "--all"], { progname: "x", scheduler: fakeScheduler(), cfg: {}, log: c.log, errorLog: c.err });
  assert.match(c.text(), /unique results/);
  assert.match(c.text(), /per-engine/);
});

test("CLI missing query exits 1 with error message", async () => {
  const c = capture();
  const rc = await runCli(["--engine", "bing"], { progname: "x", scheduler: fakeScheduler(), cfg: {}, log: c.log, errorLog: c.err });
  assert.equal(rc, 1);
  assert.match(c.text(), /query is required/);
});

test("CLI --test probes engines, single and wide with inactive summary", async () => {
  const c = capture();
  await runCli(["--test", "--engine", "bing"], { progname: "x", scheduler: fakeScheduler(), cfg: {}, log: c.log, errorLog: c.err });
  assert.match(c.text(), /Engine test/);
  assert.match(c.text(), /bing: ok · 3 result\(s\) · 42ms/);
  const c2 = capture();
  await runCli(["--test"], { progname: "x", scheduler: fakeScheduler(), cfg: {}, log: c2.log, errorLog: c2.err });
  assert.match(c2.text(), /Inactive:/);
  assert.match(c2.text(), /ddg: cooling down/);
});

test("CLI --test renders failure lines for non-ok probes", async () => {
  const failing = fakeScheduler();
  failing.status = () => [{ id: "ddg", usable: true, keyless: true }];
  const c = capture();
  await runCli(["--test"], { progname: "x", scheduler: failing, cfg: {}, log: c.log, errorLog: c.err });
  assert.match(c.text(), /ddg: failed · 0 results \(empty response\)/);
});

test("CLI --mcp serves over injected streams with progname identity", async () => {
  const input = new PassThrough(), output = new PassThrough();
  const chunks = [];
  output.on("data", (c) => chunks.push(c));
  const serving = runCli(["--mcp"], { progname: "myprog", version: "1.2.3", scheduler: fakeScheduler(), cfg: {}, log: () => {}, errorLog: () => {}, mcpInput: input, mcpOutput: output });
  input.end(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }) + "\n");
  await serving;
  const msgs = Buffer.concat(chunks).toString().trim().split("\n").map(JSON.parse);
  assert.equal(msgs[0].result.serverInfo.name, "myprog");
  assert.equal(msgs[0].result.serverInfo.version, "1.2.3");
});

test("CLI search with empty sources prints (no results); engine pin passes through", async () => {
  const empty = fakeScheduler();
  empty.search = async ({ engine }) => ({ engine, sources: [] });
  const c = capture();
  await runCli(["q", "--engine", "bing", "--max-results", "5"], { progname: "x", scheduler: empty, cfg: {}, log: c.log, errorLog: c.err });
  assert.match(c.text(), /\(no results\)/);
});


// ---------- fetch tool integration ----------

const fakeFetchImpl = async (url) => ({
  ok: true,
  url,
  headers: { get: () => "text/html" },
  text: async () => "<main><h1>Page Title</h1><p>extracted body</p></main>",
});

test("MCP free_fetch: success, validation, failure, custom tool name", async () => {
  const s = createMcpServer({ scheduler: fakeScheduler(), cfg: {}, fetchImpl: fakeFetchImpl });
  const writes = [];
  const w = (o) => writes.push(o);
  await s.handle({ id: 40, method: "tools/call", params: { name: "free_fetch", arguments: { url: "https://example.com/x" } } }, w);
  const okText = writes.at(-1).result.content[0].text;
  assert.match(okText, /Fetched: https:\/\/example\.com\/x/);
  assert.match(okText, /extracted body/);
  await s.handle({ id: 41, method: "tools/call", params: { name: "free_fetch", arguments: {} } }, w);
  assert.equal(writes.at(-1).result.isError, true);
  const bad = createMcpServer({ scheduler: fakeScheduler(), cfg: {}, fetchImpl: async () => { throw new Error("connection refused"); } });
  await bad.handle({ id: 42, method: "tools/call", params: { name: "free_fetch", arguments: { url: "https://x.com" } } }, w);
  assert.equal(writes.at(-1).result.isError, true);
  assert.match(writes.at(-1).result.content[0].text, /fetch failed: connection refused/);
  // websearch-series contract: tool name injectable as web_fetch
  const alt = createMcpServer({ scheduler: fakeScheduler(), cfg: {}, fetchToolName: "web_fetch", fetchImpl: fakeFetchImpl });
  const altWrites = [];
  await alt.handle({ id: 43, method: "tools/list" }, (o) => altWrites.push(o));
  assert.equal(altWrites[0].result.tools[1].name, "web_fetch");
  await alt.handle({ id: 44, method: "tools/call", params: { name: "web_fetch", arguments: { url: "https://x.com" } } }, (o) => altWrites.push(o));
  assert.match(altWrites.at(-1).result.content[0].text, /extracted body/);
});

test("CLI --fetch: prints content with header, error paths exit 1", async () => {
  const c = capture();
  const rc = await runCli(["--fetch", "https://example.com/x"], { progname: "x", scheduler: fakeScheduler(), cfg: {}, log: c.log, errorLog: c.err, fetchImpl: fakeFetchImpl });
  assert.equal(rc, 0);
  assert.match(c.text(), /Fetched: https:\/\/example\.com\/x \(\d+ chars\)/);
  assert.match(c.text(), /extracted body/);
  const c2 = capture();
  const rc2 = await runCli(["--fetch"], { progname: "x", scheduler: fakeScheduler(), cfg: {}, log: c2.log, errorLog: c2.err, fetchImpl: fakeFetchImpl });
  assert.equal(rc2, 1);
  assert.match(c2.text(), /--fetch <url>/);
  const c3 = capture();
  const rc3 = await runCli(["--fetch", "https://x.com"], { progname: "x", scheduler: fakeScheduler(), cfg: {}, log: c3.log, errorLog: c3.err, fetchImpl: async () => { throw new Error("HTTP 403"); } });
  assert.equal(rc3, 1);
  assert.match(c3.text(), /fetch failed: HTTP 403/);
});

test("CLI help mentions --fetch", async () => {
  const c = capture();
  await runCli(["--help"], { progname: "websearch", scheduler: fakeScheduler(), cfg: {}, log: c.log, errorLog: c.err });
  assert.match(c.text(), /--fetch <url>/);
});

test("CLI --mcp threads fetchToolName into server", async () => {
  const input = new PassThrough(), output = new PassThrough();
  const chunks = [];
  output.on("data", (c) => chunks.push(c));
  const serving = runCli(["--mcp"], { progname: "websearch", scheduler: fakeScheduler(), cfg: {}, log: () => {}, errorLog: () => {}, mcpInput: input, mcpOutput: output, fetchToolName: "web_fetch", fetchImpl: fakeFetchImpl });
  input.end(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) + "\n");
  await serving;
  const msgs = Buffer.concat(chunks).toString().trim().split("\n").map(JSON.parse);
  assert.equal(msgs[0].result.tools[1].name, "web_fetch");
});
