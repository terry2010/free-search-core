// Family-wide pre-release e2e orchestrator.
// Runs test:e2e (and artifact validation where present) across all npm packages
// in the family workspace — serially, honoring the account-concurrency=1 rule.
// Usage: node scripts/e2e-family.mjs [--with-artifact] [--only <repo,...>]
// Workspace layout assumption: all family repos are siblings of free-search-core.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const CORE_DIR = resolve(new URL("..", import.meta.url).pathname);
const WS = resolve(CORE_DIR, "..");

// npm-published package → repo dir (relative to workspace root)
const FAMILY = [
  ["free-search-core", "free-search-core"],
  ["free-mcp-search", "free-mcp-search"],
  ["@websearch/mcp", "websearch-mcp"],
  ["free-search", "free-search"],
  ["free-search-cli", "free-search-cli"],
  ["free-web-search", "free-web-search"],
  ["kilo-free-search", "kilo-free-search"],
  ["opencode-free-search", "opencode-free-search/packages/opencode"],
  ["@free-search/mcp", "free-search-mcp"],
  ["@websearch/cli", "websearch-cli"],
  ["pi-free-search", "pi-free-search"],
];

const withArtifact = !process.argv.includes("--skip-artifact"); // artifact verification is part of the gate by default (bundle/ETARGET defense means nothing unverified)
const onlyIdx = process.argv.indexOf("--only");
const only = onlyIdx >= 0 ? process.argv[onlyIdx + 1].split(",") : null;

const results = [];
for (const [pkg, rel] of FAMILY) {
  if (only && !only.some((o) => pkg.includes(o) || rel.includes(o))) continue;
  const dir = join(WS, rel);
  if (!existsSync(join(dir, "package.json"))) {
    results.push({ pkg, status: "SKIP", note: "repo missing" });
    continue;
  }
  const pj = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  if (!pj.scripts?.["test:e2e"]) {
    results.push({ pkg, status: "SKIP", note: "no test:e2e script" });
    continue;
  }
  console.log(`\n━━━ ${pkg} (${rel}) ━━━`);
  const t0 = Date.now();
  const run = spawnSync("npm", ["run", "test:e2e", "--silent"], { cwd: dir, stdio: "inherit", env: process.env });
  let status = run.status === 0 ? "PASS" : "FAIL";
  let note = `${((Date.now() - t0) / 1000).toFixed(0)}s`;
  if (status === "PASS" && withArtifact && pj.scripts?.["test:artifact"]) {
    const a = spawnSync("npm", ["run", "test:artifact", "--silent"], { cwd: dir, stdio: "inherit", env: process.env });
    if (a.status !== 0) { status = "FAIL"; note += " (artifact)"; } else note += "+artifact";
  }
  results.push({ pkg, status, note });
}

console.log("\n═══ FAMILY E2E MATRIX ═══");
let fails = 0;
for (const r of results) {
  const icon = r.status === "PASS" ? "✅" : r.status === "SKIP" ? "⏭️" : "❌";
  console.log(`${icon} ${r.status.padEnd(4)} ${r.pkg.padEnd(24)} ${r.note}`);
  if (r.status === "FAIL") fails++;
}
if (fails) { console.error(`\n${fails} package(s) failed — DO NOT PUBLISH`); process.exit(1); }
console.log("\nAll green — safe to publish.");
