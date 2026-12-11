// debuglog.js — unified evidence logging for every consumer of free-search-core
// (MCP shells, opencode/pi native plugins). Model-invisible by construction:
// nothing here ever touches the protocol surface.
//
// Control surfaces, in priority order:
//   1. FS_LOG env var  → force-enable, exact file path (QA evidence override)
//   2. ~/.free-search/config.json { "debugLog": true }  → user toggle
// Default: OFF. Toggle UX: `npx @free-search/mcp log on` prints the log folder.
import { appendFileSync, readFileSync, statSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const CONFIG_DIR = join(homedir(), ".free-search");
const CONFIG_FILE = join(CONFIG_DIR, "config.json");
const LOG_DIR = join(CONFIG_DIR, "logs");

export function logConfigPaths() {
  return { configDir: CONFIG_DIR, configFile: CONFIG_FILE, logDir: LOG_DIR };
}

export function readDebugConfig() {
  try {
    const parsed = JSON.parse(readFileSync(CONFIG_FILE, "utf8"));
    return { debugLog: parsed.debugLog === true };
  } catch {
    return { debugLog: false };
  }
}

export function writeDebugConfig(enabled) {
  mkdirSync(CONFIG_DIR, { recursive: true });
  let existing = {};
  try { existing = JSON.parse(readFileSync(CONFIG_FILE, "utf8")); } catch {}
  existing.debugLog = enabled === true;
  writeFileSync(CONFIG_FILE, JSON.stringify(existing, null, 2) + "\n");
}

// --- runtime state with mtime-based config re-read (1s resolution cache) ---
let cachedMtimeMs = -1;
let cachedEnabled = false;
let lastCheck = 0;

function configEnabled() {
  const now = Date.now();
  if (now - lastCheck < 1000) return cachedEnabled; // 1s缓存, 避免每调用一次stat
  lastCheck = now;
  let mtime = -1;
  try { mtime = statSync(CONFIG_FILE).mtimeMs; } catch { mtime = -1; }
  if (mtime !== cachedMtimeMs) {
    cachedMtimeMs = mtime;
    cachedEnabled = readDebugConfig().debugLog;
  }
  return cachedEnabled;
}

function activeLogPath() {
  const envPath = process.env.FS_LOG;
  if (envPath) return envPath; // QA override: always on, exact path
  if (!configEnabled()) return null;
  const day = new Date().toISOString().slice(0, 10);
  return join(LOG_DIR, `free-search-${day}.jsonl`);
}

export function logEvent(event, data) {
  const path = activeLogPath();
  if (!path) return;
  try {
    mkdirSync(LOG_DIR, { recursive: true });
    appendFileSync(path, JSON.stringify({ ts: new Date().toISOString(), event, ...data }) + "\n");
  } catch {}
}
