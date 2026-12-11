# free-search-core

<p align="center"><img src="https://raw.githubusercontent.com/terry2010/free-search-core/master/assets/logo.svg" width="96" alt="free-search logo"></p>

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

Result shape is consensus-native — `hits` counts corroborating engines, `engines` names them:

```js
all.results[0]
// { url, title, snippet, engines: ["exa","keenable","tavily"], hits: 3, bestPosition: 1 }
all.byEngine
// [{ id:"exa", ok:true, count:8, ms:412 }, { id:"ddg", ok:false, class:"bot-wall", ms:1800 }]
```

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

One engine layer, many ways to use it — this package is the foundation everything else is built on:

**This repo** — `free-search-core` on npm: the shared engine library for developers embedding keyless multi-engine search in their own tools. **Start here if you're building something.**

**npm packages built on it** (all keyless, all MIT):

- **MCP servers** — `free-mcp-search` (main shell; most host plugins wrap this), `@free-search/mcp`, `@websearch/mcp`
- **Terminal CLIs** — `free-search` (flagship: CLI + `--mcp` server), `free-search-cli`, `free-web-search`, `@websearch/cli` (bin `websearch`)
- **Native plugins** — `kilo-free-search` (Kilo), `opencode-free-search` (opencode editor), `pi-free-search` (pi agent)

**Host plugin repos** on github.com/terry2010: `claude-free-search` (Claude Code plugin, also serves Codex and Grok marketplaces), `copilot-free-search`, `junie-free-search`, `cline-free-search`, `cursor-free-search`, `vibe-free-search`.

All free (MIT), no accounts or API keys required.

## Quality

170+ offline tests — real parsers against recorded responses, transport tested over real sockets, failure injection at every layer. Line coverage ≥90% enforced by CI gate. Live acceptance suite runs against real engines.

## License

MIT — derived from [dsh-free-search](https://www.npmjs.com/package/dsh-free-search) by dshtoo, original copyright retained.
