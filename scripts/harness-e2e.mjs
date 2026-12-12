// Harness-integration e2e — verifies the REAL host integration layer on this machine.
// The artifact gate (e2e-family.mjs) proves packages aren't broken; THIS proves hosts accept them.
// Model-free mechanical checks only — deterministic, read-only w.r.t. host configs.
// SKIP means host not installed here — not a failure. FAIL means integration regression.
// Usage: node scripts/harness-e2e.mjs [--only <substr>]
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, lstatSync, readlinkSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execSync } from "node:child_process";

const HOME = process.env.HOME;
const WS = resolve(new URL("..", import.meta.url).pathname, "..");
function resolve(...a) { return join(...a); }
const onlyIdx = process.argv.indexOf("--only");
const only = onlyIdx >= 0 ? process.argv[onlyIdx + 1] : null;
const results = [];

function run(cmd, args, timeout = 30000) {
  const r = spawnSync(cmd, args, { encoding: "utf8", timeout, env: process.env });
  return { code: r.status, out: (r.stdout ?? "") + (r.stderr ?? "") };
}
function check(host, name, fn) {
  if (only && !host.includes(only)) return;
  try {
    const r = fn();
    results.push({ host, name, status: r.pass ? "PASS" : "FAIL", note: r.note ?? "" });
  } catch (e) {
    results.push({ host, name, status: "FAIL", note: String(e?.message ?? e).slice(0, 120) });
  }
}
function skip(host, name, note) {
  if (only && !host.includes(only)) return;
  results.push({ host, name, status: "SKIP", note });
}

// ─── codex: plugin cache structure (the dotfile-catastrophe regression guard) ───
check("codex", "plugin list contains free-search", () => {
  const r = run("codex", ["plugin", "list"], 20000);
  if (r.code == null) return { pass: false, note: "codex binary missing" };
  const ok = /free-search/i.test(r.out);
  return { pass: ok, note: ok ? "listed" : `not in plugin list: ${r.out.slice(0, 100)}` };
});
check("codex", "plugin cache holds NON-HIDDEN plugin.json + mcp.json (dotfiles do not survive)", () => {
  const base = join(HOME, ".codex/plugins/cache/free-search/free-search");
  if (!existsSync(base)) return { pass: false, note: "no plugin cache — install first" };
  const vers = readdirSync(base);
  const latest = vers.sort().pop();
  const dir = join(base, latest);
  const has = (f) => existsSync(join(dir, f));
  const ok = has("plugin.json") && has("mcp.json");
  return { pass: ok, note: ok ? `cache v${latest} well-formed` : `cache v${latest} missing non-hidden manifests (dotfile bug regressed?)` };
});

// ─── vibe: config parse + server entry alive ───
check("vibe", "config.toml parses with MCP server entry", () => {
  const p = join(HOME, ".vibe/config.toml");
  if (!existsSync(p)) return { pass: false, note: "no vibe config" };
  const src = readFileSync(p, "utf8");
  const has = /free-mcp-search|free-search/.test(src) || /\[\[?mcp/i.test(src);
  return { pass: has, note: has ? "server entry present" : "no free-search server in vibe config" };
});

// ─── claude: plugin validate on flagship marketplace ───
check("claude", "claude plugin validate passes on flagship repo", () => {
  const r = run("claude", ["plugin", "validate", join(WS, "claude-free-search")], 30000);
  if (r.code == null) return { pass: false, note: "claude binary missing" };
  const ok = r.code === 0 && !/error/i.test(r.out.slice(0, 400));
  return { pass: ok, note: ok ? "validate green" : r.out.slice(0, 120) };
});

// ─── claude directory-readiness: the SUBMITTED folder, not just the marketplace ───
// Repo-root validate only reads .claude-plugin/marketplace.json; the Directory
// submission target is plugins/free-search — schema + archive-hygiene checks
// (--profile directory --strict) live there and were ungated until 2026-12-12.
const CLAUDE_PLUGIN_DIR = join(WS, "claude-free-search/plugins/free-search");

check("claude", "plugin folder passes directory-profile strict validation", () => {
  const r = run("claude", ["plugin", "validate", "--profile", "directory", "--strict", CLAUDE_PLUGIN_DIR], 60000);
  if (r.code == null) return { pass: false, note: "claude binary missing" };
  return { pass: r.code === 0, note: r.code === 0 ? "strict clean" : r.out.slice(0, 140) };
});

check("claude", "plugin manifests share one version", () => {
  const vers = [];
  for (const rel of ["plugin.json", ".claude-plugin/plugin.json", ".codex-plugin/plugin.json"]) {
    try { vers.push(JSON.parse(readFileSync(join(CLAUDE_PLUGIN_DIR, rel), "utf8")).version); }
    catch { vers.push("?"); }
  }
  for (const rel of [".claude-plugin/marketplace.json", ".grok-plugin/marketplace.json"]) {
    try {
      const m = JSON.parse(readFileSync(join(WS, "claude-free-search", rel), "utf8"));
      vers.push(m.plugins?.[0]?.version);
    } catch { vers.push("?"); }
  }
  const uniq = [...new Set(vers)];
  return { pass: uniq.length === 1 && uniq[0] !== undefined, note: uniq.join(",") };
});

check("claude", "mcp.json pinned shell resolves on npm registry", () => {
  const bad = [];
  for (const rel of ["mcp.json", ".mcp.json"]) {
    const p = join(CLAUDE_PLUGIN_DIR, rel);
    if (!existsSync(p)) { bad.push(`${rel}: missing`); continue; }
    const args = Object.values(JSON.parse(readFileSync(p, "utf8")).mcpServers ?? {})[0]?.args ?? [];
    const target = args.find((a) => /^[a-z@]/.test(a) && a.includes("@", 1) || a.startsWith("@"));
    const at = target ? target.lastIndexOf("@") : -1;
    if (!target || at <= 0) { bad.push(`${rel}: no exact pin in args`); continue; }
    const pkg = target.slice(0, at), want = target.slice(at + 1);
    const v = run("npm", ["view", `${pkg}@${want}`, "version"], 30000);
    const got = v.out.trim().split("\n").filter(Boolean).pop() ?? "";
    if (v.code !== 0 || got !== want) bad.push(`${rel}: ${pkg}@${want} → ${got.slice(0, 60) || "ETARGET"}`);
  }
  return { pass: bad.length === 0, note: bad.length ? bad.join(" | ") : "pins resolve" };
});

check("claude", "plugin.json network.hosts covers core endpoint defaults", () => {
  // Every `|| "https://host` env-default in core lib/ is a connection target the
  // Directory security scan can flag as undisclosed — declaration must not drift.
  const hosts = new Set();
  const walk = (d) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f), st = lstatSync(p);
      if (st.isDirectory()) walk(p);
      else if (f.endsWith(".js")) {
        for (const m of readFileSync(p, "utf8").matchAll(/\|\|\s*["'`](https?:\/\/)([a-zA-Z0-9.-]+)/g)) hosts.add(m[2]);
      }
    }
  };
  walk(join(WS, "free-search-core/lib"));
  const pj = JSON.parse(readFileSync(join(CLAUDE_PLUGIN_DIR, ".claude-plugin/plugin.json"), "utf8"));
  const declared = new Set(pj.network?.hosts ?? []);
  const missing = [...hosts].filter((h) => !declared.has(h));
  return { pass: missing.length === 0, note: missing.length ? `undeclared: ${missing.join(",")}` : `${hosts.size} endpoints covered` };
});

// ─── junie: fresh clone canonical structure + symlinks survive git ───
check("junie", "fresh clone keeps canonical layout + symlinks", () => {
  const tmp = mkdtempSync(join(tmpdir(), "junie-mkt-"));
  try {
    const g = run("git", ["clone", "--depth", "1", "https://github.com/terry2010/junie-free-search", join(tmp, "r")], 60000);
    if (g.code !== 0) return { pass: false, note: `clone failed: ${g.out.slice(0, 100)}` };
    const root = join(tmp, "r");
    const canonical = existsSync(join(root, "extensions/free-search/extension.json"));
    const skill = existsSync(join(root, "extensions/free-search/skills/consensus-search/SKILL.md"));
    const link = lstatSync(join(root, "skills")).isSymbolicLink?.() ?? false;
    const ok = canonical && skill && link;
    return { pass: ok, note: ok ? "canonical+symlink intact" : `canonical=${canonical} skill=${skill} symlink=${link}` };
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

// ─── pi: installed extensions include pi-free-search ───
check("pi", "pi list shows pi-free-search installed", () => {
  const r = run("pi", ["list"], 20000);
  if (r.code == null) return { pass: false, note: "pi binary missing" };
  const ok = /free-search/i.test(r.out);
  return { pass: ok, note: ok ? "installed" : `not in pi list: ${r.out.slice(0, 120)}` };
});

// ─── cline: CLI present + plugin state readable ───
check("cline", "cline CLI responds", () => {
  const r = run("cline", ["--version"], 15000);
  if (r.code == null) return { pass: false, note: "cline binary missing" };
  return { pass: r.code === 0, note: (r.out ?? "").trim().slice(0, 60) };
});

// ─── naming contract: per-host (serverKey, envTools) matrix — drift guard ───
// Armor-layered naming (2026-12-11 evidence-based):
//   armored hosts (prefix in tool name) get key=brand + bare wire names via env;
//   claude keeps key=web (plugin layer already carries brand);
//   flat/weak hosts (vibe/grok/native/cursor) keep series defaults, NO env.
const BARE_ENV = { FS_TOOL_SEARCH: "search", FS_TOOL_FETCH: "fetch", FS_TOOL_PROBE: "probe" };
const NAMING_CONTRACT = [
  ["claude/.mcp.json", "claude-free-search/plugins/free-search/.mcp.json", "web", BARE_ENV],
  ["claude/mcp.json", "claude-free-search/plugins/free-search/mcp.json", "free-search", BARE_ENV],
  ["junie/.mcp.json", "junie-free-search/extensions/free-search/mcp/.mcp.json", "free-search", BARE_ENV],
  ["copilot/mcp.json", "copilot-free-search/mcp.json", "free-search", BARE_ENV],
  ["cline/mcp.json", "cline-free-search/mcp.json", "free-search", BARE_ENV],
  ["cursor/mcp.json", "cursor-free-search/mcp.json", "free-search", null], // unverified host: series fallback
  ["vibe/.mcp.json", "vibe-free-search/.mcp.json", "free-search", null],
  ["vibe/mcp.json", "vibe-free-search/mcp.json", "free-search", null],
];
check("naming", "plugin mcp.json files match per-host naming contract", () => {
  const bad = [];
  for (const [label, rel, wantKey, wantEnv] of NAMING_CONTRACT) {
    const p = join(WS, rel);
    if (!existsSync(p)) { bad.push(`${label}: missing`); continue; }
    try {
      const d = JSON.parse(readFileSync(p, "utf8"));
      const srv = d.mcpServers ?? {};
      const keys = Object.keys(srv);
      if (keys.length !== 1 || keys[0] !== wantKey) { bad.push(`${label}: key=${keys}`); continue; }
      const env = srv[keys[0]].env ?? null;
      if (wantEnv === null) {
        if (env !== null) bad.push(`${label}: unexpected env (flat host must keep series defaults)`);
      } else {
        for (const [k, v] of Object.entries(wantEnv)) {
          if (env?.[k] !== v) { bad.push(`${label}: env.${k}=${env?.[k]}`); break; }
        }
      }
    } catch (e) { bad.push(`${label}: parse ${String(e).slice(0, 60)}`); }
  }
  return { pass: bad.length === 0, note: bad.length ? bad.join(" | ") : `${NAMING_CONTRACT.length} files conform` };
});

// ─── manifest pointer guard: plugin.json mcpServers must point to NON-HIDDEN mcp.json ───
// Dotfiles do not survive host cache copies (the 2026-12 dotfile disaster).
// .codex-plugin/plugin.json once pointed at ./.mcp.json — caught 2026-12-12.
check("naming", "claude plugin manifests point mcpServers at ./mcp.json (no dotfiles)", () => {
  const base = join(WS, "claude-free-search/plugins/free-search");
  const manifests = ["plugin.json", ".claude-plugin/plugin.json", ".codex-plugin/plugin.json"];
  const bad = [];
  for (const rel of manifests) {
    const p = join(base, rel);
    if (!existsSync(p)) { bad.push(`${rel}: missing`); continue; }
    try {
      const ptr = JSON.parse(readFileSync(p, "utf8")).mcpServers;
      // absent = host reads its conventional dotfile (.claude-plugin spec) — fine;
      // present = MUST be the portable non-hidden ./mcp.json
      if (ptr !== undefined && ptr !== "./mcp.json") bad.push(`${rel}: mcpServers=${JSON.stringify(ptr)}`);
    } catch (e) { bad.push(`${rel}: parse ${String(e).slice(0, 60)}`); }
  }
  return { pass: bad.length === 0, note: bad.length ? bad.join(" | ") : `${manifests.length} manifests → ./mcp.json` };
});

// ─── naming/wire: plugin env actually produces bare trio over JSON-RPC ───
// Closes the loop the naming contract opens: config env → real wire names.
// Host-side composite (mcp__plugin_..._web__search) is host rendering — out of
// scope; what we verify is the wire names feeding it are exactly search/fetch/probe.
check("naming", "plugin env injections yield bare trio on the wire", () => {
  const shellBin = join(WS, "free-mcp-search/bin/free-search.js");
  const RPC = [
    '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"harness","version":"1"}}}',
    '{"jsonrpc":"2.0","method":"notifications/initialized"}',
    '{"jsonrpc":"2.0","id":2,"method":"tools/list"}',
    "",
  ].join("\n");
  const armored = NAMING_CONTRACT.filter(([, , , env]) => env !== null);
  const bad = [];
  for (const [label, rel] of armored) {
    const cfg = JSON.parse(readFileSync(join(WS, rel), "utf8"));
    const env = { ...process.env, ...(Object.values(cfg.mcpServers)[0].env ?? {}) };
    const r = spawnSync("node", [shellBin], { input: RPC, encoding: "utf8", timeout: 45000, env });
    let names = null;
    for (const line of (r.stdout ?? "").split("\n")) {
      try {
        const d = JSON.parse(line);
        if (d?.id === 2) names = (d.result?.tools ?? []).map((t) => t.name).sort();
      } catch { /* non-JSON lines */ }
    }
    const want = ["fetch", "probe", "search"];
    if (JSON.stringify(names) !== JSON.stringify(want)) bad.push(`${label}: ${JSON.stringify(names)}`);
  }
  return { pass: bad.length === 0, note: bad.length ? bad.join(" | ") : `${armored.length} configs → bare trio verified` };
});

// ─── matrix ───
console.log("\n═══ HARNESS E2E MATRIX (host-integration layer) ═══");
let fail = 0, passN = 0, skipN = 0;
for (const r of results) {
  const mark = r.status === "PASS" ? "✅" : r.status === "SKIP" ? "⤼ " : "❌";
  console.log(`${mark} ${r.status.padEnd(4)} ${r.host.padEnd(8)} ${r.name}${r.note ? `  — ${r.note}` : ""}`);
  if (r.status === "FAIL") fail++; else if (r.status === "PASS") passN++; else skipN++;
}
console.log(`\n${passN} pass / ${fail} fail / ${skipN} skip`);
process.exit(fail ? 1 : 0);
