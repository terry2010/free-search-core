// Probe parallelism + wall-clock cap: host tool budgets (vibe: 60s) cannot
// absorb serial probing — 2 dead engines at 33s each already exceed it.
// Probe must fan out in parallel and cap each engine independently.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createMcpServer } from "../lib/mcp-server.js";

function slowScheduler(delays) {
  return {
    status() {
      return Object.keys(delays).map((id) => ({ id, usable: true, keyless: true }));
    },
    async testEngine(id) {
      const d = delays[id];
      if (d === Infinity) return new Promise(() => {});
      await new Promise((r) => setTimeout(r, d));
      return { engine: id, ok: true, count: 1, ms: d };
    },
    async search() { return { engine: "x", sources: [] }; },
    async searchAll() { return { results: [], byEngine: [] }; },
  };
}

async function probeAll(server, args = {}) {
  const writes = [];
  await server.handle({ id: 1, method: "tools/call", params: { name: "free_search_test", arguments: args } }, (o) => writes.push(o));
  return writes[0];
}

test("probe-all fans out in parallel: total time is max, not sum", async () => {
  const s = createMcpServer({ scheduler: slowScheduler({ a: 900, b: 900, c: 900 }), cfg: {} });
  const t0 = Date.now();
  const res = await probeAll(s);
  const total = Date.now() - t0;
  assert.ok(total < 2000, `serial would take ~2700ms, parallel should be ~900ms — got ${total}ms`);
  const text = res.result.content[0].text;
  assert.ok(text.includes("- a: ok") && text.includes("- b: ok") && text.includes("- c: ok"));
});

test("hanging engine is capped and reported as timeout, not awaited forever", async () => {
  process.env.FS_PROBE_CAP_MS = "400";
  try {
    const s = createMcpServer({ scheduler: slowScheduler({ fast: 50, hung: Infinity }), cfg: {} });
    const t0 = Date.now();
    const res = await probeAll(s);
    const total = Date.now() - t0;
    assert.ok(total < 3000, `cap should trigger at 400ms — got ${total}ms`);
    const text = res.result.content[0].text;
    assert.ok(text.includes("- fast: ok"), text);
    assert.ok(text.includes("- hung: failed") && text.includes("probe timeout"), text);
  } finally {
    delete process.env.FS_PROBE_CAP_MS;
  }
});

test("probe output preserves declared engine order regardless of completion order", async () => {
  const s = createMcpServer({ scheduler: slowScheduler({ zzz: 60, aaa: 300, mmm: 150 }), cfg: {} });
  const res = await probeAll(s);
  const text = res.result.content[0].text;
  const zi = text.indexOf("- zzz:"), ai = text.indexOf("- aaa:"), mi = text.indexOf("- mmm:");
  assert.ok(zi >= 0 && ai > zi && mi > ai, `order should be declaration order zzz,aaa,mmm: ${text}`);
});

test("single-engine probe still works", async () => {
  const s = createMcpServer({ scheduler: slowScheduler({ fast: 50 }), cfg: {} });
  const res = await probeAll(s, { engine: "fast" });
  assert.ok(res.result.content[0].text.includes("- fast: ok"));
});
