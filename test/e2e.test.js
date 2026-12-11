// free-search-core LIVE end-to-end tests — real network, real engines, no mocks.
// These are pre-release gates: they validate the package actually works in the
// user's real network environment. Run: npm run test:e2e
// NOTE: deliberately uses ambient proxy env vars — validating reality is the point.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Fresh cache dir per run — stale cooldowns/cache must not mask live breakage.
process.env.FS_CACHE_DIR = mkdtempSync(join(tmpdir(), "fs-e2e-core-"));

const { createScheduler, normalizeConfig, fetchPage, ENGINE_IDS, ENGINE_META } = await import("../index.js");

const cfg = normalizeConfig();
const scheduler = createScheduler();
const CAP_MS = 20000;
const capped = (p, ms = CAP_MS) =>
  Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error("e2e timeout")), ms))]);

test("e2e probe: at least 2 keyless engines alive in this network", { timeout: 120000 }, async () => {
  const keyless = ENGINE_IDS.filter((id) => !ENGINE_META[id]?.keyRequired);
  const probes = await Promise.all(
    keyless.map((id) => capped(scheduler.testEngine(id, cfg)).catch((e) => ({ engine: id, ok: false, error: e.message })))
  );
  const alive = probes.filter((p) => p?.ok);
  const report = probes.map((p) => `${p.engine}:${p.ok ? "ok" : "FAIL"}`).join(" ");
  console.log(`  [e2e] probe matrix (${alive.length}/${keyless.length} alive): ${report}`);
  assert.ok(alive.length >= 2, `expected >=2 alive keyless engines, got ${alive.length} — matrix: ${report}`);
  assert.ok(probes.every((p) => !p.ok || (p.count > 0 && typeof p.ms === "number")), "ok probe missing count/latency — false-alive guard");
  assert.ok(probes.filter((p) => !p.ok).every((p) => p.error || p.skipped), "failed probe missing error diagnostic");
});

test("e2e search: real query returns well-formed results", { timeout: 60000 }, async () => {
  const result = await capped(scheduler.search({ query: "python latest stable release version", maxResults: 5, cfg }));
  assert.ok(result, "search returned nothing");
  const sources = result.sources ?? [];
  assert.ok(sources.length >= 1, `expected >=1 source, got ${sources.length} — chain broken`);
  for (const s of sources.slice(0, 3)) {
    assert.ok(s.url && /^https?:\/\//.test(s.url), `source missing valid url: ${JSON.stringify(s)}`);
    assert.ok(typeof s.title === "string" && s.title.length > 0, `source missing title: ${s.url}`);
  }
  console.log(`  [e2e] search served-by=${result.servedBy ?? result.engine ?? "?"} count=${sources.length} first=${sources[0]?.url}`);
});

test("e2e search with timeRange: param accepted, results returned", { timeout: 60000 }, async () => {
  const result = await capped(scheduler.search({ query: "technology news", maxResults: 3, timeRange: "week", cfg }));
  assert.ok((result.sources ?? []).length >= 1, "timeRange search returned zero results");
});

test("e2e searchAll fan-out: multiple engines report, consensus emerges", { timeout: 90000 }, async () => {
  const fanout = await capped(scheduler.searchAll({ query: "nodejs LTS schedule", cfg }), 60000);
  const byEngine = fanout?.byEngine ?? [];
  assert.ok(byEngine.length >= 2, `expected >=2 engines in fan-out, got ${byEngine.length}`);
  const okEngines = byEngine.filter((e) => e.ok && (e.sources ?? []).length > 0);
  console.log(`  [e2e] fan-out ok-engines=${okEngines.length}/${byEngine.length} consensus-results=${(fanout.results ?? []).length}: ${byEngine.map((e) => `${e.id}:${e.ok ? "ok" : "x"}`).join(" ")}`);
  assert.ok(okEngines.length >= 1, "fan-out produced zero usable engines");
  assert.ok((fanout.results ?? []).length >= 1, "fan-out produced empty consensus");
});

test("e2e fetch example.com: content extraction works", { timeout: 45000 }, async () => {
  const page = await capped(fetchPage({ url: "https://example.com" }), 30000);
  const text = typeof page === "string" ? page : (page?.text ?? page?.content ?? page?.markdown ?? "");
  assert.ok(text.length > 50, `fetch returned suspiciously little content (${text.length} chars)`);
  assert.ok(/documentation examples|example domain/i.test(text), `expected example.com body in content, got: ${text.slice(0, 120)}`);
});

test("e2e fetch real-world page: python.org extracts meaningful content", { timeout: 45000 }, async () => {
  const page = await capped(fetchPage({ url: "https://www.python.org/downloads/" }), 30000);
  const text = typeof page === "string" ? page : (page?.text ?? page?.content ?? page?.markdown ?? "");
  assert.ok(/python/i.test(text) && text.length > 200, `python.org extraction weak (${text.length} chars)`);
  console.log(`  [e2e] python.org fetch chars=${text.length}`);
});

test("e2e fetch atypical page: httpbin fixture sentinel content survives extraction", { timeout: 45000 }, async () => {
  const page = await capped(fetchPage({ url: "https://httpbin.org/html" }), 30000);
  const text = typeof page === "string" ? page : (page?.text ?? page?.content ?? page?.markdown ?? "");
  assert.ok(/moby-?dick|herman melville/i.test(text), `atypical-page extraction lost sentinel content: ${text.slice(0, 120)}`);
});
