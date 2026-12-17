#!/usr/bin/env node
/**
 * scripts/mcp-memory-daemon.mjs
 * 
 * Secondary fallback automation for Ray Sandbox MCP memory.
 * 
 * This daemon works INDEPENDENTLY of OpenCode hooks. It watches OpenCode's
 * conversation/session state files for changes and auto-retains new messages
 * to PostgreSQL via the MCP bridge. It serves as a safety net when OpenCode
 * hooks fail to load or fire.
 *
 * Modes:
 *   watch   - Watch conversation directory for new/modified files (default)
 *   poll    - Poll OpenCode state directory at fixed intervals
 *   once    - Single retention pass then exit
 *
 * Environment variables:
 *   RAY_MCP_URL              MCP server URL (default: http://localhost:4319/mcp)
 *   RAY_MCP_TENANT_ID        Tenant ID (default: sandbox-tenant)
 *   RAY_MCP_BANK_ID          Bank ID (default: secondbrainog)
 *   RAY_MCP_PROJECT_ID       Project ID (default: SECOND-BRAIN)
 *   RAY_MCP_AGENT_ID         Agent ID (default: opencode)
 *   RAY_MCP_SCOPES           Scopes (default: memory:read memory:write events:write)
 *   RAY_OPENAI_STATE_DIR     OpenCode state directory (default: ~/.config/opencode)
 *   RAY_CONVERSATION_DIR     Conversation/session files directory
 *   RAY_POLL_INTERVAL_MS     Poll interval in ms (default: 30000)
 *   RAY_WATCH_DEBOUNCE_MS    Debounce for file watcher (default: 2000)
 *   RAY_MEMORY_STATE_DIR     Daemon state directory for dedup tracking
 *
 * Usage:
 *   node scripts/mcp-memory-daemon.mjs watch
 *   node scripts/mcp-memory-daemon.mjs poll
 *   node scripts/mcp-memory-daemon.mjs once
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import chokidar from 'chokidar';

const MCP_URL = process.env.RAY_MCP_URL ?? 'http://localhost:4319/mcp';
const TENANT_ID = process.env.RAY_MCP_TENANT_ID ?? 'sandbox-tenant';
const BANK_ID = process.env.RAY_MCP_BANK_ID ?? 'secondbrainog';
const PROJECT_ID = process.env.RAY_MCP_PROJECT_ID ?? 'SECOND-BRAIN';
const AGENT_ID = process.env.RAY_MCP_AGENT_ID ?? 'opencode';
const SCOPES = process.env.RAY_MCP_SCOPES ?? 'memory:read memory:write events:write';
const STATE_DIR = process.env.RAY_MEMORY_STATE_DIR ?? path.join(os.homedir(), '.config', 'opencode', 'ray-memory-state');
const POLL_INTERVAL_MS = parseInt(process.env.RAY_POLL_INTERVAL_MS ?? '30000', 10);
const DEBOUNCE_MS = parseInt(process.env.RAY_WATCH_DEBOUNCE_MS ?? '2000', 10);

// Ensure state dir exists
fs.mkdirSync(STATE_DIR, { recursive: true });
const RETAINED_HASHES_FILE = path.join(STATE_DIR, 'retained-hashes.json');
const SESSION_OFFSETS_FILE = path.join(STATE_DIR, 'session-offsets.json');

let retainedHashes = new Set();
let sessionOffsets = new Map();

// --- Persistence helpers ---

function loadJsonFile(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function saveJsonFile(file, data) {
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

function initPersistence() {
  const savedHashes = loadJsonFile(RETAINED_HASHES_FILE, []);
  retainedHashes = new Set(savedHashes);
  const savedOffsets = loadJsonFile(SESSION_OFFSETS_FILE, {});
  sessionOffsets = new Map(Object.entries(savedOffsets));
}

function persist() {
  saveJsonFile(RETAINED_HASHES_FILE, Array.from(retainedHashes));
  saveJsonFile(SESSION_OFFSETS_FILE, Object.fromEntries(sessionOffsets));
}

function contentHash(text) {
  return crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);
}

function isAlreadyRetained(hash) {
  return retainedHashes.has(hash);
}

function markRetained(hash) {
  retainedHashes.add(hash);
  persist();
}

// --- MCP client ---

let client = null;
let transport = null;

async function connect() {
  if (client) return client;
  client = new Client({ name: "ray-memory-daemon", version: "1.0.0" });
  transport = new StreamableHTTPClientTransport(new URL(MCP_URL));
  await client.connect(transport);
  return client;
}

async function close() {
  try { await transport?.close(); } catch {}
  client = null;
  transport = null;
}

async function retainViaMCP({ content, role = "user", tags = [], filePath = null }) {
  const c = await connect();
  const args = {
    bankId: BANK_ID,
    projectId: PROJECT_ID,
    content,
    speaker: role,
    tags,
    ...(filePath ? { file_path: filePath } : {}),
  };
  const res = await c.callTool({ name: "retain", arguments: args });
  return res;
}

// --- Conversation file discovery ---

function findOpenCodeStateDir() {
  const candidates = [
    process.env.RAY_OPENAI_STATE_DIR,
    path.join(os.homedir(), '.config', 'opencode'),
    path.join(os.homedir(), '.opencode'),
    path.join(os.homedir(), 'AppData', 'Local', 'opencode'),
    path.join(os.homedir(), 'AppData', 'Roaming', 'opencode'),
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return null;
}

function findConversationFiles(stateDir) {
  if (!stateDir || !fs.existsSync(stateDir)) return [];
  const files = [];
  try {
    for (const entry of fs.readdirSync(stateDir, { withFileTypes: true })) {
      const full = path.join(stateDir, entry.name);
      if (entry.isDirectory()) {
        files.push(...findConversationFiles(full));
      } else if (entry.name.match(/\.(json|jsonl|log|md)$/i)) {
        files.push(full);
      }
    }
  } catch {}
  return files;
}

function readFileLines(file, fromLine = 0) {
  try {
    const content = fs.readFileSync(file, 'utf8');
    const lines = content.split('\n');
    return lines.slice(fromLine).filter((l) => l.trim()).map((l, i) => ({ line: fromLine + i, text: l }));
  } catch {
    return [];
  }
}

// --- Retention logic ---

async function retainConversationFile(file) {
  const offset = sessionOffsets.get(file) ?? 0;
  const lines = readFileLines(file, offset);
  if (lines.length === 0) return { retained: 0, skipped: 0 };

  let retained = 0;
  let skipped = 0;

  for (const { line, text } of lines) {
    const hash = contentHash(text);
    if (isAlreadyRetained(hash)) {
      skipped++;
      continue;
    }

    try {
      await retainViaMCP({
        content: text,
        role: "user", // File watcher can't determine role reliably; default to user
        tags: ["auto-retain", "file-watcher", path.basename(file)],
        file_path: file,
      });
      markRetained(hash);
      retained++;
    } catch (err) {
      // Fail-safe: log but continue
      process.stderr.write(`[memory-daemon] retain failed for line ${line}: ${err.message}\n`);
    }
  }

  // Update offset to end of file
  const totalLines = readFileLines(file).length;
  sessionOffsets.set(file, totalLines);
  persist();

  return { retained, skipped, totalLines };
}

async function scanConversationFiles() {
  const stateDir = findOpenCodeStateDir();
  if (!stateDir) {
    process.stderr.write(`[memory-daemon] No OpenCode state directory found\n`);
    return { scanned: 0, retained: 0, skipped: 0 };
  }

  const files = findConversationFiles(stateDir);
  let totalRetained = 0;
  let totalSkipped = 0;

  for (const file of files) {
    try {
      const result = await retainConversationFile(file);
      totalRetained += result.retained;
      totalSkipped += result.skipped;
    } catch (err) {
      process.stderr.write(`[memory-daemon] scan failed for ${file}: ${err.message}\n`);
    }
  }

  return { scanned: files.length, retained: totalRetained, skipped: totalSkipped };
}

// --- Watch mode ---

let watcher = null;
let debounceTimer = null;
const pendingFiles = new Set();

function scheduleWatchScan() {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(async () => {
    const files = Array.from(pendingFiles);
    pendingFiles.clear();
    for (const file of files) {
      try {
        await retainConversationFile(file);
      } catch (err) {
        process.stderr.write(`[memory-daemon] watch retain failed for ${file}: ${err.message}\n`);
      }
    }
  }, DEBOUNCE_MS);
}

async function startWatch() {
  const stateDir = findOpenCodeStateDir();
  if (!stateDir) {
    throw new Error('No OpenCode state directory found for watch mode');
  }

  watcher = chokidar.watch(stateDir, {
    ignored: /(^|[\/\\])\../, // ignore dotfiles
    persistent: true,
    ignoreInitial: true,
  });

  watcher.on('add', (file) => { pendingFiles.add(file); scheduleWatchScan(); });
  watcher.on('change', (file) => { pendingFiles.add(file); scheduleWatchScan(); });
  watcher.on('unlink', (file) => { pendingFiles.delete(file); });

  process.stderr.write(`[memory-daemon] Watching ${stateDir} for conversation changes\n`);
}

// --- Main ---

async function main() {
  initPersistence();
  const mode = process.argv[2] ?? 'watch';

  try {
    switch (mode) {
      case 'once': {
        const result = await scanConversationFiles();
        process.stdout.write(JSON.stringify({ mode: 'once', ...result }, null, 2));
        break;
      }
      case 'poll': {
        while (true) {
          const result = await scanConversationFiles();
          process.stdout.write(JSON.stringify({ mode: 'poll', ...result, ts: new Date().toISOString() }) + '\n');
          await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
        }
      }
      case 'watch': {
        await startWatch();
        process.stderr.write('[memory-daemon] Watch mode active. Press Ctrl+C to stop.\n');
        // Keep process alive
        await new Promise(() => {});
      }
      default: {
        process.stderr.write(`Usage: node scripts/mcp-memory-daemon.mjs <watch|poll|once>\n`);
        process.exit(1);
      }
    }
  } catch (err) {
    process.stderr.write(`[memory-daemon] Fatal: ${err.message}\n`);
    process.exit(1);
  } finally {
    if (watcher) watcher.close();
    await close();
  }
}

main().catch((err) => {
  process.stderr.write(`[memory-daemon] Unhandled: ${err.message}\n`);
  process.exit(1);
});
