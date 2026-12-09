// Family-shared CLI implementation. Thin bins delegate here with their own
// progname so help text matches the command the user actually typed.
// Fully injectable (scheduler/cfg/log) for in-process offline testing.
import { createScheduler } from "./scheduler.js";
import { normalizeConfig, ENGINE_IDS } from "./config.js";
import { createMcpServer } from "./mcp-server.js";
import { fetchPage } from "./fetch.js";

export async function runCli(args, {
  progname = "free-search",
  version,
  env = process.env,
  scheduler,
  cfg,
  log = console.log,
  errorLog = console.error,
  mcpInput,
  mcpOutput,
  fetchImpl,
  fetchToolName,
  searchToolName,
  probeToolName,
} = {}) {
  const flag = (name) => args.includes(name);
  const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };

  if (flag("--help") || flag("-h") || args.length === 0) {
    log(`${progname} — keyless multi-engine web search

Usage:
  ${progname} "query"                 fallback-chain search
  ${progname} "query" --engine bing   pin one engine
  ${progname} "query" --all           parallel fan-out, consensus-ranked
  ${progname} --mcp                   run stdio MCP server
  ${progname} --engines               list engine ids
  ${progname} --test                  probe all engines (health check)
  ${progname} --test --engine bing    probe one engine
  ${progname} --fetch <url>           fetch page content as markdown

Options: --max-results N (1-30)`);
    return 0;
  }

  const resolvedCfg = cfg ?? normalizeConfig({});
  const resolvedScheduler = scheduler ?? createScheduler({ env });

  if (flag("--engines")) {
    log(ENGINE_IDS.join("\n"));
    return 0;
  }

  if (flag("--test")) {
    const states = resolvedScheduler.status(resolvedCfg);
    const single = opt("--engine");
    const targets = single ? [{ id: single }] : states.filter((st) => st.usable);
    log('Engine test (query "opencode"):');
    for (const target of targets) {
      const r = await resolvedScheduler.testEngine(target.id, resolvedCfg);
      log(
        r.ok
          ? `- ${r.engine}: ok · ${r.count} result(s) · ${r.ms}ms`
          : `- ${r.engine}: ${r.skipped ? "skipped" : "failed"} · ${r.error ?? "unknown error"}${r.class ? ` [${r.class}]` : ""}`,
      );
    }
    const inactive = states.filter((st) => st.cooling || (!st.usable && st.keyless));
    if (inactive.length) {
      log("\nInactive:");
      inactive.forEach((st) => log(`- ${st.id}: ${st.cooling ? "cooling down" : "not usable (disabled/missing config)"}`));
    }
    return 0;
  }

  if (flag("--mcp")) {
    await createMcpServer({ scheduler: resolvedScheduler, cfg: resolvedCfg, serverInfo: { name: progname, version }, fetchToolName, searchToolName, probeToolName, fetchImpl }).serve(mcpInput ?? process.stdin, mcpOutput ?? process.stdout);
    return 0;
  }

  if (flag("--fetch")) {
    const url = opt("--fetch");
    if (!url || url.startsWith("--")) {
      errorLog("usage: " + progname + " --fetch <url>");
      return 1;
    }
    try {
      const maxChars = opt("--max-chars") ? Number(opt("--max-chars")) : undefined;
      const page = await fetchPage({ url, maxChars, fetchImpl });
      log(`Fetched: ${page.finalUrl} (${page.chars} chars${page.truncated ? ", truncated" : ""})`);
      log("");
      log(page.text);
    } catch (e) {
      errorLog(`fetch failed: ${e?.message ?? String(e)}`);
      return 1;
    }
    return 0;
  }

  const query = args.filter((a) => !a.startsWith("--") && a !== opt("--engine") && a !== opt("--max-results")).join(" ").trim();
  if (!query) {
    errorLog("query is required");
    return 1;
  }
  const maxResults = opt("--max-results") ? Number(opt("--max-results")) : undefined;
  const engine = flag("--all") ? "all" : opt("--engine");
  if (engine === "all") {
    const out = await resolvedScheduler.searchAll({ query, maxResults, cfg: resolvedCfg });
    log(`Fan-out: ${out.results.length} unique results`);
    out.results.forEach((r, i) => log(`${i + 1}. ${r.title} [${r.engines.join(",")}]\n   ${r.url}`));
    log("--- per-engine ---");
    out.byEngine.forEach((e) => log(`${e.id}: ${e.ok ? `${e.count} results` : `failed (${e.error ?? "unusable"})`}`));
  } else {
    const out = await resolvedScheduler.search({ query, engine, maxResults, cfg: resolvedCfg });
    log(`Engine: ${out.engine ?? engine}`);
    out.sources.forEach((r, i) => log(`${i + 1}. ${r.title}\n   ${r.url}${r.snippet ? `\n   ${r.snippet}` : ""}`));
    if (!out.sources.length) log("(no results)");
  }
  return 0;
}
