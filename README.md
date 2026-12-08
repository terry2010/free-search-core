# free-search-core

**Keyless multi-engine web search for Node.js — no API keys, no dependencies, no single point of failure.**

25 free search engines behind a failure-aware fallback chain, with cross-engine consensus fan-out. The shared foundation of the free-search family: [OpenCode plugin](https://github.com/terry2010/opencode-free-search) · [pi extension](https://github.com/terry2010/pi-free-search) · [CLI + MCP server](https://github.com/terry2010/free-search).

[![npm](https://img.shields.io/npm/v/free-search-core)](https://www.npmjs.com/package/free-search-core)
[![license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![node](https://img.shields.io/badge/node-%3E%3D20-green)](https://nodejs.org)
[![dependencies](https://img.shields.io/badge/dependencies-0-brightgreen)](package.json)

## Why?

Every free search engine has bad days — bot-walls, quota exhaustion, regional blocks, flaky scraping. Tools that depend on *one* engine die with it. free-search-core treats engine failure as a certainty and designs around it:

- **Fallback chain** — engines tried in order, first healthy result wins
- **Failure classification** — quota / bot-wall / auth / region-block / transient, each with its own cooldown duration (a bot-walled engine is skipped for hours, not retried every search)
- **Persistent cooldown memory** — survives restarts; tomorrow doesn't re-pay today's tuition
- **Consensus fan-out** — query all engines in parallel, dedupe by URL, rank by cross-engine agreement
- **Proxy-aware** — HTTP/HTTPS/SOCKS5, CONNECT tunnels, gzip/deflate/brotli
- **Zero runtime dependencies** — auditable in an afternoon, nothing to supply-chain-attack

## Install

```bash
npm install free-search-core
```

## Quick start

```js
import { createScheduler, normalizeConfig } from "free-search-core";

// long-lived: cooldowns and cache persist across searches
const scheduler = createScheduler({ env: process.env });
const cfg = normalizeConfig({});

const out = await scheduler.search({ query: "opencode ai agent", cfg });
for (const s of out.sources) console.log(s.title, s.url);
```

## Fan-out: every engine at once

```js
const all = await scheduler.searchAll({ query: "awesome-opencode-market", cfg });

console.log(`${all.results.length} unique URLs`);
// results deduplicated by URL, ranked by cross-engine consensus —
// entries carry `hits` (how many engines returned them) and `engines` (which)

console.log(all.byEngine);
// honest per-engine breakdown: count, latency, failure class
```

Fan-out burns one round of every anonymous quota per call — use it for verification and high-stakes queries, not as the default path.

## Configuration

```js
const cfg = normalizeConfig({
  chain: ["bing", "exa", "anysearch", "keenable", "parallel", "tinyfish", "tavily"],
  disabledEngines: ["ddg"],        // bot-wall prone on datacenter IPs
  keys: { zhihu: "sk-..." },       // keyed engines join when configured + chained
  lang: "zh",                      // Accept-Language / market parameters
  maxResults: 10,
  cacheTtlSeconds: 900,
  timeRange: { days: 7 },          // translated to each engine's native filter
});
```

## Engines

**Keyless / anonymous tier:** bing · ddg · ddg-lite · anysearch · exa · keenable · firecrawl · parallel · tinyfish · you · tavily · searxng
**Key-required (opt-in):** zhihu (global/site) · baidu · bocha · zhipu · doubao · aliyun · metaso
**SERP scrapers:** baidu-html · so360 · sogou · wechat · toutiao

## API

| export | purpose |
|---|---|
| `createScheduler({env, logger})` | long-lived scheduler (cooldowns + cache) |
| `scheduler.search({query, cfg, engine?, maxResults?, timeRange?, signal?})` | fallback-chain search → `{sources, engine, note?}` |
| `scheduler.searchAll({query, cfg, maxResults?})` | parallel fan-out → `{results, byEngine}` |
| `scheduler.testEngine(id, cfg)` | live single-engine probe |
| `scheduler.status(cfg)` | per-engine usability/cooldown snapshot |
| `search({query, config})` | one-shot convenience (fresh scheduler) |
| `normalizeConfig(cfg)` | defaults + validation |
| `ENGINE_IDS` / `ENGINE_META` / `DEFAULT_CHAIN` | registry introspection |
| `classifyFailure(err)` | failure-class taxonomy |

## The free-search family

One engine layer, four ways to use it — pick yours:

- **[free-search](https://github.com/terry2010/free-search)** — the command-line tool and MCP server. Type `free-search "anything"` in your terminal, or plug it into Claude Code / Cursor / any MCP host. **Start here if unsure.**
- **[free-search-core](https://github.com/terry2010/free-search-core)** — the engine library everything is built on: 25 search engines, zero dependencies, zero API keys. For developers embedding search in their own tools.
- **[opencode-free-search](https://github.com/terry2010/opencode-free-search)** — the plugin for the OpenCode AI editor. Routes its built-in web search through the 25-engine chain.
- **[pi-free-search](https://github.com/terry2010/pi-free-search)** — the extension for the pi terminal coding agent.

All four are free (MIT), need no accounts or API keys, and share the same engine core.

## Quality

170+ offline tests — real parsers against recorded responses, transport tested over real sockets, failure injection at every layer. Line coverage ≥90% enforced by CI gate. Live acceptance suite runs against real engines.

## License

MIT — derived from [dsh-free-search](https://www.npmjs.com/package/dsh-free-search) by dshtoo, original copyright retained.
