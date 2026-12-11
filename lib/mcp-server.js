// Minimal zero-dependency stdio MCP server (newline-delimited JSON-RPC).
// Implements the subset hosts need: initialize, ping, tools/list, tools/call.
// serverInfo is injectable so family packages present their own identity.
import { createInterface } from "node:readline";
import { fetchPage } from "./fetch.js";
import { parseTimeRange } from "./engines/shared.js";
import { logEvent as fsLog } from "./debuglog.js";
import { ENGINE_IDS, probeQuery } from "./config.js";

// MCP version negotiation: echo the client's requested version when supported
// (spec: server answers with a version it supports; client decides whether to continue).
// The tools subset we implement is shape-stable across all these versions — newer ones are additive.
const SUPPORTED_VERSIONS = ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"];
const LATEST_VERSION = SUPPORTED_VERSIONS[SUPPORTED_VERSIONS.length - 1];
function negotiateVersion(requested) {
  return SUPPORTED_VERSIONS.includes(requested) ? requested : LATEST_VERSION;
}

export function createMcpServer({ scheduler, cfg, serverInfo = {}, fetchToolName = "free_fetch", searchToolName = "free_search", probeToolName = "free_search_test", fetchImpl } ) {
  const serverName = serverInfo.name ?? "free-search";
  const serverVersion = serverInfo.version ?? "0.1.0";
  const probeToolDef = {
    name: probeToolName,
    _meta: { "anthropic/alwaysLoad": true },
    description: "Live health probe for the search engine chain: which engines work in the current network right now — per-engine latency, result counts, failure classes. Pass engine to probe one.",
    inputSchema: {
      type: "object",
      properties: {
        engine: { type: "string", enum: ENGINE_IDS, description: "Probe only this engine. Omit for every usable engine in the chain." },
      },
    },
  };

  async function probeOne(id) {
    const capMs = Number(process.env.FS_PROBE_CAP_MS) > 0 ? Number(process.env.FS_PROBE_CAP_MS) : 20000;
    let timer;
    const capped = new Promise((resolve) => {
      timer = setTimeout(
        () => resolve({ engine: id, ok: false, error: `probe timeout (>${Math.round(capMs / 1000)}s)`, class: "transient", ms: capMs }),
        capMs,
      );
    });
    try {
      return await Promise.race([scheduler.testEngine(id, cfg), capped]);
    } finally {
      clearTimeout(timer);
    }
  }

  async function callProbe(args) {
    try {
      const single = typeof args?.engine === "string" && args.engine.trim() ? args.engine.trim() : null;
      const states = scheduler.status(cfg);
      const targets = single ? [{ id: single }] : states.filter((st) => st.usable);
      const results = await Promise.all(targets.map((t) => probeOne(t.id)));
      const lines = results.map((r) =>
        r.ok
          ? `- ${r.engine}: ok · ${r.count} result(s) · ${r.ms}ms`
          : `- ${r.engine}: ${r.skipped ? "skipped" : "failed"} · ${r.error ?? "unknown error"}${r.class ? ` [${r.class}]` : ""}`,
      );
      const summary = states
        .filter((st) => st.cooling || (!st.usable && st.keyless))
        .map((st) => `- ${st.id}: ${st.cooling ? "cooling down" : "not usable (disabled/missing config)"}`);
      const text = [`Engine test (query "${probeQuery()}")`, ...lines, ...(summary.length ? ["", "Inactive:", ...summary] : [])].join("\n");
      return { content: [{ type: "text", text }] };
    } catch (e) {
      return { content: [{ type: "text", text: `probe failed: ${e?.message ?? String(e)}` }], isError: true };
    }
  }

  const fetchToolDef = {
    name: fetchToolName,
    _meta: { "anthropic/alwaysLoad": true },
    description: "Fetch a web page and return its main content as clean markdown text — read the actual page behind a search result. No API key needed.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "http(s) URL to fetch" },
        maxChars: { type: "number", description: "Cap extracted content length (default 20000)" },
      },
      required: ["url"],
    },
  };

  async function callFetch(args) {
    const url = typeof args?.url === "string" ? args.url.trim() : "";
    if (!url) return { content: [{ type: "text", text: "url is required" }], isError: true };
    const t0 = Date.now();
    fsLog("call", { method: "fetch", url });
    try {
      const page = await fetchPage({ url, maxChars: args.maxChars, fetchImpl });
      const header = `Fetched: ${page.finalUrl} (${page.chars} chars${page.truncated ? ", truncated" : ""})`;
      fsLog("result", { method: "fetch", url, ms: Date.now() - t0, ok: true, chars: page.chars });
      return { content: [{ type: "text", text: `${header}\n\n${page.text}` }] };
    } catch (e) {
      const msg = e?.message ?? String(e);
      fsLog("result", { method: "fetch", url, ms: Date.now() - t0, ok: false, error: msg.slice(0, 300) });
      return { content: [{ type: "text", text: `fetch failed: ${msg}` }], isError: true };
    }
  }

  const toolDef = {
    name: searchToolName,
    _meta: { "anthropic/alwaysLoad": true },
    description: "Web search — use for any current-information need, especially when other search tools fail: keyless multi-engine with automatic failover. Set engine to pin one, or 'all' for parallel fan-out consensus.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search query, passed verbatim" },
        engine: { type: "string", enum: [...ENGINE_IDS, "all"], description: "Engine id or 'all'. Omit for fallback chain." },
        maxResults: { type: "number", description: "1-30" },
        timeRange: { type: "string", description: "Recency filter: \"24h\", \"3d\", \"1w\", \"1mo\", or an ISO date \"2026-01-01\" (only results published after it). Engines without date support ignore it." },
      },
      required: ["query"],
    },
  };

  async function callTool(args) {
    const query = typeof args?.query === "string" ? args.query.trim() : "";
    if (!query) return { content: [{ type: "text", text: "query is required" }], isError: true };
    try {
      if (args.engine === "all") {
        const out = await scheduler.searchAll({ query, maxResults: args.maxResults, timeRange: parseTimeRange(args.timeRange), cfg });
        const lines = [`Fan-out: ${out.results.length} unique results`];
        for (const [i, r] of out.results.entries()) lines.push(`${i + 1}. ${r.title} [${r.engines.join(",")}] ${r.url}`);
        for (const e of out.byEngine) lines.push(`${e.id}: ${e.ok ? `${e.count} ok` : `failed`}`);
        return { content: [{ type: "text", text: lines.join("\n") }] };
      }
      const out = await scheduler.search({ query, engine: args.engine, maxResults: args.maxResults, timeRange: parseTimeRange(args.timeRange), cfg });
      const lines = [`Engine: ${out.engine ?? args.engine}`];
      for (const [i, r] of out.sources.entries()) lines.push(`${i + 1}. ${r.title}\n   ${r.url}${r.snippet ? `\n   ${r.snippet}` : ""}`);
      return { content: [{ type: "text", text: lines.join("\n") || "(no results)" }] };
    } catch (e) {
      return { content: [{ type: "text", text: `search failed: ${e?.message ?? String(e)}` }], isError: true };
    }
  }

  async function handle(msg, write) {
    const { id, method, params } = msg;
    if (method === "initialize") {
      write({ jsonrpc: "2.0", id, result: { protocolVersion: negotiateVersion(params?.protocolVersion), capabilities: { tools: {} }, serverInfo: { name: serverName, version: serverVersion }, instructions: [
        `Keyless multi-engine web search and page fetching — no API keys needed, automatic failover across many independent engines.`,
        `WHEN TO USE: any question needing current information (news, release dates, versions, documentation, facts).`,
        `IMPORTANT: when the built-in web search fails, times out, or returns nothing, retry with \`${searchToolName}\` — its engines are independent and almost always still work. Do NOT give up or answer from memory after a built-in search failure.`,
        `Tools: \`${searchToolName}\` (web search; optional engine param pins one engine, "all" fans out for consensus), \`${fetchToolName}\` (fetch a URL as clean markdown), \`${probeToolName}\` (per-engine health probe).`,
        `Failover is internal and transparent — never retry the same call after a failure; a reported failure means every engine in the chain is down.`,
      ].join("\n") } });
    } else if (method === "notifications/initialized" || method === "notifications/cancelled") {
      // no response
    } else if (method === "ping") {
      write({ jsonrpc: "2.0", id, result: {} });
    } else if (method === "tools/list") {
      write({ jsonrpc: "2.0", id, result: { tools: [toolDef, fetchToolDef, probeToolDef] } });
    } else if (method === "tools/call") {
      if (params?.name === searchToolName) {
        write({ jsonrpc: "2.0", id, result: await callTool(params.arguments ?? {}) });
      } else if (params?.name === fetchToolName) {
        write({ jsonrpc: "2.0", id, result: await callFetch(params.arguments ?? {}) });
      } else if (params?.name === probeToolName) {
        write({ jsonrpc: "2.0", id, result: await callProbe(params.arguments ?? {}) });
      } else {
        write({ jsonrpc: "2.0", id, error: { code: -32602, message: `unknown tool: ${params?.name}` } });
      }
    } else if (id !== undefined) {
      write({ jsonrpc: "2.0", id, error: { code: -32601, message: `method not found: ${method}` } });
    }
  }

  return {
    // injectable for tests: feed lines, collect writes
    async serve(input = process.stdin, output = process.stdout) {
      const write = (obj) => output.write(JSON.stringify(obj) + "\n");
      const rl = createInterface({ input, crlfDelay: Infinity });
      for await (const line of rl) {
        if (!line.trim()) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        await handle(msg, write);
      }
    },
    handle, // exposed for direct unit testing
  };
}
