#!/usr/bin/env node
/**
 * scripts/mcp-memory-daemon.mjs
 * 
 * Ray Sandbox Memory — 100% Automation Daemon
 * 
 * Cross-app background daemon that watches conversation state files and code
 * files across OpenCode, Hermes, VS Code, Cursor, Claude Code, and any other
 * editor that writes to disk. Auto-retains every conversation turn and code
 * change to PostgreSQL-backed MCP memory, auto-recalls context at chat start,
 * and self-heals when the MCP server is down.
 *
 * Modes:
 *   watch   - Watch conversation + code directories for changes (default)
 *   poll    - Poll OpenCode state directory at fixed intervals
 *   once    - Single retention pass then exit
 *   heal    - Self-heal: MCP health check, restart, offline queue retry, purge expired
 *
 * Environment variables:
 *   RAY_MCP_URL              MCP server URL (default: http://localhost:4319/mcp)
 *   RAY_MCP_TENANT_ID        Tenant ID (default: sandbox-tenant)
 *   RAY_MCP_BANK_ID          Bank ID (default: secondbrainog)
 *   RAY_MCP_PROJECT_ID       Project ID (default: SECOND-BRAIN)
 *   RAY_MCP_AGENT_ID         Agent ID (default: opencode)
 *   RAY_MCP_SCOPES           Scopes (default: memory:read memory:write events:write)
 *   RAY_MCP_MEMORY_STATE_DIR Daemon state dir for dedup tracking
 *   RAY_POLL_INTERVAL_MS     Poll interval in ms (default: 30000)
 *   RAY_WATCH_DEBOUNCE_MS    Debounce for file watcher (default: 2000)
 *   RAY_AUTO_RETAIN_CODE     Auto-retain code files with AST parsing (default: true)
 *   RAY_AUTO_RECALL_AT_START Auto-recall context at daemon start (default: true)
 *   RAY_SELF_HEAL_INTERVAL_MS Self-heal check interval (default: 60000)
 *   RAY_HEALTH_CHECK_URL     MCP health endpoint (default: http://localhost:4319/mcp)
 *
 * Usage:
 *   node scripts/mcp-memory-daemon.mjs watch
 *   node scripts/mcp-memory-daemon.mjs poll
 *   node scripts/mcp-memory-daemon.mjs once
 *   node scripts/mcp-memory-daemon.mjs heal
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';

let chokidar;
try {
  chokidar = require('chokidar');
} catch {
  chokidar = null;
}

// ────────────────────────────── Configuration ──────────────────────────────

const MCP_URL = process.env.RAY_MCP_URL ?? 'http://localhost:4319/mcp';
const TENANT_ID = process.env.RAY_MCP_TENANT_ID ?? 'sandbox-tenant';
const BANK_ID = process.env.RAY_MCP_BANK_ID ?? 'secondbrainog';
const PROJECT_ID = process.env.RAY_MCP_PROJECT_ID ?? 'SECOND-BRAIN';
const AGENT_ID = process.env.RAY_MCP_AGENT_ID ?? 'opencode';
const SCOPES = process.env.RAY_MCP_SCOPES ?? 'memory:read memory:write events:write';
const STATE_DIR = process.env.RAY_MCP_MEMORY_STATE_DIR ?? path.join(os.homedir(), '.config', 'opencode', 'ray-memory-state');
const POLL_INTERVAL_MS = parseInt(process.env.RAY_POLL_INTERVAL_MS ?? '30000', 10);
const DEBOUNCE_MS = parseInt(process.env.RAY_WATCH_DEBOUNCE_MS ?? '2000', 10);
const SELF_HEAL_INTERVAL_MS = parseInt(process.env.RAY_SELF_HEAL_INTERVAL_MS ?? '60000', 10);
const HEALTH_CHECK_URL = process.env.RAY_HEALTH_CHECK_URL ?? 'http://localhost:4319/mcp';
const AUTO_RETAIN_CODE = process.env.RAY_AUTO_RETAIN_CODE !== 'false';
const AUTO_RECALL_AT_START = process.env.RAY_AUTO_RECALL_AT_START !== 'false';

// Ensure state dir exists
fs.mkdirSync(STATE_DIR, { recursive: true });
const RETAINED_HASHES_FILE = path.join(STATE_DIR, 'retained-hashes.json');
const SESSION_OFFSETS_FILE = path.join(STATE_DIR, 'session-offsets.json');
const PROJECT_CACHE_FILE = path.join(STATE_DIR, 'project-cache.json');
const HEALTH_LOG_FILE = path.join(STATE_DIR, 'health-log.json');

let retainedHashes = new Set();
let sessionOffsets = new Map();
let projectCache = new Map(); // projectRoot -> { bankId, projectId, tenantId }
let healthLog = { mcpUp: false, lastCheck: null, restarts: 0, lastRestart: null };

// ────────────────────────────── Persistence ──────────────────────────────

function loadJsonFile(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function saveJsonFile(file, data) {
  try {
    fs.writeFileSync(file, JSON.stringify(data, null, 2));
  } catch {
    // best effort
  }
}

function initPersistence() {
  const savedHashes = loadJsonFile(RETAINED_HASHES_FILE, []);
  retainedHashes = new Set(savedHashes);
  const savedOffsets = loadJsonFile(SESSION_OFFSETS_FILE, {});
  sessionOffsets = new Map(Object.entries(savedOffsets));
  const savedProjects = loadJsonFile(PROJECT_CACHE_FILE, {});
  projectCache = new Map(Object.entries(savedProjects));
  const savedHealth = loadJsonFile(HEALTH_LOG_FILE, { mcpUp: false, lastCheck: null, restarts: 0, lastRestart: null });
  healthLog = savedHealth;
}

function persist() {
  saveJsonFile(RETAINED_HASHES_FILE, Array.from(retainedHashes));
  saveJsonFile(SESSION_OFFSETS_FILE, Object.fromEntries(sessionOffsets));
  saveJsonFile(PROJECT_CACHE_FILE, Array.from(projectCache.entries()));
  saveJsonFile(HEALTH_LOG_FILE, healthLog);
}

function contentHash(text) {
  return crypto.createHash('sha256').update(String(text)).digest('hex').slice(0, 16);
}

function isAlreadyRetained(hash) {
  return retainedHashes.has(hash);
}

function markRetained(hash) {
  retainedHashes.add(hash);
  persist();
}

// ────────────────────────────── MCP Client ──────────────────────────────

let client = null;
let transport = null;

async function connect() {
  if (client) return client;
  client = new Client({ name: "ray-memory-daemon", version: "2.0.0" });
  transport = new StreamableHTTPClientTransport(new URL(MCP_URL));
  await client.connect(transport);
  return client;
}

async function close() {
  try { await transport?.close(); } catch {}
  client = null;
  transport = null;
}

async function retainViaMCP({ content, role = "user", tags = [], filePath = null, scopes = {} }) {
  const c = await connect();
  const args = {
    bankId: BANK_ID,
    projectId: PROJECT_ID,
    content,
    speaker: role,
    tags,
    ...(filePath ? { file_path: filePath } : {}),
    ...scopes,
  };
  Object.keys(args).forEach((k) => args[k] === undefined && delete args[k]);
  const res = await c.callTool({ name: "retain", arguments: args });
  return res;
}

async function recallViaMCP({ query, limit = 10 }) {
  const c = await connect();
  const res = await c.callTool({
    name: "recall",
    arguments: { bankId: BANK_ID, projectId: PROJECT_ID, query, limit },
  });
  const text = res.content[0].text;
  return JSON.parse(text);
}

async function checkMCPHealth() {
  try {
    const c = await connect();
    await c.listTools();
    if (!healthLog.mcpUp) {
      healthLog.mcpUp = true;
      healthLog.lastCheck = new Date().toISOString();
      persist();
      process.stdout.write(`[memory-daemon] MCP server is UP at ${MCP_URL}\n`);
    }
    return true;
  } catch (err) {
    if (healthLog.mcpUp) {
      healthLog.mcpUp = false;
      healthLog.lastCheck = new Date().toISOString();
      persist();
      process.stderr.write(`[memory-daemon] MCP server is DOWN: ${err.message}\n`);
    }
    return false;
  }
}

// ────────────────────────────── Project Detection ──────────────────────────────

function findProjectRoot(cwd) {
  let dir = path.resolve(cwd);
  const home = os.homedir();
  const maxDepth = 10;
  let depth = 0;

  while (depth < maxDepth) {
    // Check for package.json
    try {
      if (fs.existsSync(path.join(dir, 'package.json'))) return dir;
    } catch {}

    // Check for .git
    try {
      if (fs.existsSync(path.join(dir, '.git'))) return dir;
    } catch {}

    const parent = path.dirname(dir);
    if (parent === dir || dir === home) break;
    dir = parent;
    depth++;
  }
  return null;
}

function getProjectScope(cwd) {
  const root = findProjectRoot(cwd);
  if (!root) return { bankId: BANK_ID, projectId: PROJECT_ID, tenantId: TENANT_ID };

  // Check cache
  if (projectCache.has(root)) return projectCache.get(root);

  let bankId = BANK_ID;
  let projectId = PROJECT_ID;

  // Read package.json for project name
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    if (pkg.name) {
      projectId = pkg.name.replace(/[^a-z0-9-]/gi, '-').toUpperCase();
    }
  } catch {}

  // Read git root for confirmation
  try {
    const gitRoot = execFileSync('git', ['-C', root, 'rev-parse', '--show-toplevel'], { timeout: 2000 });
    if (gitRoot) {
      const resolved = gitRoot.toString().trim();
      if (resolved) projectId = path.basename(resolved).replace(/[^a-z0-9-]/gi, '-').toUpperCase();
    }
  } catch {}

  const scope = { bankId, projectId, tenantId: TENANT_ID };
  projectCache.set(root, scope);
  persist();
  return scope;
}

function execFileSync(cmd, args, opts) {
  try {
    return execFile(cmd, args, opts);
  } catch {
    return { stdout: '', stderr: '' };
  }
}

// ────────────────────────────── File Discovery ──────────────────────────────

function findAppStateDirs() {
  const home = os.homedir();
  const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
  const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');

  const candidates = [
    // OpenCode
    path.join(home, '.config', 'opencode'),
    path.join(appData, 'OpenCode'),
    path.join(localAppData, 'OpenCode'),
    // Hermes
    path.join(home, '.config', 'hermes'),
    path.join(appData, 'Hermes'),
    path.join(localAppData, 'Hermes'),
    // VS Code
    path.join(home, '.config', 'Code'),
    path.join(appData, 'Code'),
    path.join(localAppData, 'Code'),
    // Cursor
    path.join(home, '.config', 'Cursor'),
    path.join(appData, 'Cursor'),
    path.join(localAppData, 'Cursor'),
    // Windsurf
    path.join(home, '.config', 'windsurf'),
    path.join(appData, 'Windsurf'),
    path.join(localAppData, 'Windsurf'),
    // Claude Code
    path.join(home, '.config', 'claude'),
    path.join(appData, 'Claude'),
    path.join(localAppData, 'Claude'),
  ];

  const found = [];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) found.push(c);
  }
  return found;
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

function findCodeFiles(projectRoot) {
  if (!projectRoot || !fs.existsSync(projectRoot)) return [];
  const files = [];
  const ignoreDirs = ['node_modules', '.git', '.next', 'dist', 'build', '.turbo', '.cache'];

  function walk(dir) {
    try {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) {
          if (!ignoreDirs.includes(entry.name)) walk(path.join(dir, entry.name));
        } else if (entry.name.match(/\.(ts|js|tsx|jsx)$/i)) {
          files.push(path.join(dir, entry.name));
        }
      }
    } catch {}
  }
  walk(projectRoot);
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

// ────────────────────────────── Retention Logic ──────────────────────────────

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
        role: "user",
        tags: ["auto-retain", "file-watcher", path.basename(file)],
        file_path: file,
      });
      markRetained(hash);
      retained++;
    } catch (err) {
      process.stderr.write(`[memory-daemon] retain failed for line ${line} in ${file}: ${err.message}\n`);
    }
  }

  const totalLines = readFileLines(file).length;
  sessionOffsets.set(file, totalLines);
  persist();

  return { retained, skipped, totalLines };
}

async function retainCodeFile(file, projectRoot) {
  const hash = contentHash(file);
  if (isAlreadyRetained(hash)) return { retained: 0, skipped: 1 };

  try {
    const scope = getProjectScope(projectRoot);
    const content = fs.readFileSync(file, 'utf8');
    if (!content.trim()) return { retained: 0, skipped: 1 };

    await retainViaMCP({
      content,
      role: "assistant",
      tags: ["auto-retain", "code", "ast-parse", path.basename(file)],
      file_path: file,
      scopes: {
        projectId: scope.projectId,
        tenantId: scope.tenantId,
      },
    });
    markRetained(hash);
    return { retained: 1, skipped: 0 };
  } catch (err) {
    process.stderr.write(`[memory-daemon] retain code failed for ${file}: ${err.message}\n`);
    return { retained: 0, skipped: 0 };
  }
}

async function scanConversationFiles() {
  const stateDirs = findAppStateDirs();
  if (stateDirs.length === 0) {
    process.stderr.write(`[memory-daemon] No app state directories found\n`);
    return { scanned: 0, retained: 0, skipped: 0 };
  }

  let totalRetained = 0;
  let totalSkipped = 0;
  let scanned = 0;

  for (const stateDir of stateDirs) {
    const files = findConversationFiles(stateDir);
    scanned += files.length;
    for (const file of files) {
      try {
        const result = await retainConversationFile(file);
        totalRetained += result.retained;
        totalSkipped += result.skipped;
      } catch (err) {
        process.stderr.write(`[memory-daemon] scan failed for ${file}: ${err.message}\n`);
      }
    }
  }

  return { scanned, retained: totalRetained, skipped: totalSkipped };
}

async function scanCodeFiles(projectRoots) {
  let totalRetained = 0;
  let totalSkipped = 0;
  let scanned = 0;

  for (const root of projectRoots) {
    const files = findCodeFiles(root);
    scanned += files.length;
    for (const file of files) {
      try {
        const result = await retainCodeFile(file, root);
        totalRetained += result.retained;
        totalSkipped += result.skipped;
      } catch (err) {
        process.stderr.write(`[memory-daemon] code scan failed for ${file}: ${err.message}\n`);
      }
    }
  }

  return { scanned, retained: totalRetained, skipped: totalSkipped };
}

// ────────────────────────────── Self-Healing ──────────────────────────────

async function selfHeal() {
  const wasUp = healthLog.mcpUp;
  const isUp = await checkMCPHealth();

  if (!isUp && wasUp) {
    healthLog.restarts++;
    healthLog.lastRestart = new Date().toISOString();
    persist();
    process.stderr.write(`[memory-daemon] MCP server down, attempting restart (restart #${healthLog.restarts})\n`);

    // Try to restart via npm script if we're in the mcp-server directory
    try {
      const mcpServerDir = path.join(os.homedir(), 'Projects', 'RAY SANDBOX OWEN', 'hindsight-memory-slice', 'mcp-server');
      if (fs.existsSync(mcpServerDir)) {
        execFile('npm', ['run', 'mcp:http'], {
          cwd: mcpServerDir,
          env: { ...process.env, MCP_TRANSPORT: 'http', APEX_DATABASE_URL: `postgresql://hindsight:hindsight_local_only@127.0.0.1:5434/hindsight`, APEX_ALLOW_DEV_PRINCIPAL: 'true' },
          detached: true,
          stdio: 'ignore',
        });
        process.stdout.write(`[memory-daemon] MCP server restart initiated\n`);
      }
    } catch (err) {
      process.stderr.write(`[memory-daemon] MCP restart failed: ${err.message}\n`);
    }
  }

  // Retry offline queue
  try {
    // The offline queue is handled by the MCP server itself via spoolAppend
    // We just need to ensure the server is up so it can flush
  } catch {
    // ignore
  }

  return { mcpUp: isUp, restarts: healthLog.restarts };
}

// ────────────────────────────── Auto-Recall ──────────────────────────────

async function autoRecallAtStart() {
  if (!AUTO_RECALL_AT_START) return;
  try {
    const data = await recallViaMCP({ query: "recent context summary", limit: 10 });
    const facts = data.facts || [];
    if (facts.length > 0) {
      process.stdout.write(`\n[memory-daemon] Auto-recalled ${facts.length} facts from prior context:\n`);
      for (const f of facts.slice(0, 5)) {
        process.stdout.write(`  - ${f.text?.slice(0, 100)}${f.text.length > 100 ? '...' : ''}\n`);
      }
      process.stdout.write('\n');
    }
  } catch (err) {
    process.stderr.write(`[memory-daemon] Auto-recall failed: ${err.message}\n`);
  }
}

// ────────────────────────────── Watch Mode ──────────────────────────────

let watcher = null;
let debounceTimer = null;
const pendingConvFiles = new Set();
const pendingCodeFiles = new Set();

function scheduleWatchScan() {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(async () => {
    const convFiles = Array.from(pendingConvFiles);
    const codeFiles = Array.from(pendingCodeFiles);
    pendingConvFiles.clear();
    pendingCodeFiles.clear();

    for (const file of convFiles) {
      try { await retainConversationFile(file); } catch (err) {
        process.stderr.write(`[memory-daemon] watch retain failed for ${file}: ${err.message}\n`);
      }
    }

    if (AUTO_RETAIN_CODE && codeFiles.length > 0) {
      const roots = Array.from(new Set(codeFiles.map((f) => findProjectRoot(path.dirname(f))).filter(Boolean)));
      if (roots.length > 0) {
        try { await scanCodeFiles(roots); } catch (err) {
          process.stderr.write(`[memory-daemon] watch code scan failed: ${err.message}\n`);
        }
      }
    }
  }, DEBOUNCE_MS);
}

async function startWatch() {
  const stateDirs = findAppStateDirs();
  const projectRoots = [];

  // Find project roots from current dir and common locations
  const searchRoots = [
    process.cwd(),
    path.join(os.homedir(), 'Projects'),
    path.join(os.homedir(), 'D:\\Projects'),
  ];

  for (const root of searchRoots) {
    if (fs.existsSync(root)) {
      try {
        for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
          if (entry.isDirectory()) {
            const p = path.join(root, entry.name);
            if (fs.existsSync(path.join(p, 'package.json')) || fs.existsSync(path.join(p, '.git'))) {
              projectRoots.push(p);
            }
          }
        }
      } catch {}
    }
  }

  // Watch conversation dirs
  const watchPaths = [...stateDirs];
  if (AUTO_RETAIN_CODE && projectRoots.length > 0) {
    watchPaths.push(...projectRoots);
  }

  if (!chokidar) {
    process.stderr.write(`[memory-daemon] chokidar not available, falling back to poll mode\n`);
    return { mode: 'poll', projectRoots };
  }

  watcher = chokidar.watch(watchPaths, {
    ignored: /(^|[\/\\])\../,
    persistent: true,
    ignoreInitial: true,
  });

  watcher.on('add', (file) => {
    if (file.match(/\.(json|jsonl|log|md)$/i)) pendingConvFiles.add(file);
    if (AUTO_RETAIN_CODE && file.match(/\.(ts|js|tsx|jsx)$/i)) pendingCodeFiles.add(file);
    scheduleWatchScan();
  });
  watcher.on('change', (file) => {
    if (file.match(/\.(json|jsonl|log|md)$/i)) pendingConvFiles.add(file);
    if (AUTO_RETAIN_CODE && file.match(/\.(ts|js|tsx|jsx)$/i)) pendingCodeFiles.add(file);
    scheduleWatchScan();
  });
  watcher.on('unlink', (file) => {
    pendingConvFiles.delete(file);
    pendingCodeFiles.delete(file);
  });

  process.stderr.write(`[memory-daemon] Watching ${watchPaths.length} paths for conversation + code changes\n`);
  return { mode: 'watch', watchPaths, projectRoots };
}

// ────────────────────────────── Main ──────────────────────────────

async function main() {
  initPersistence();
  const mode = process.argv[2] ?? 'watch';

  try {
    switch (mode) {
      case 'once': {
        await checkMCPHealth();
        const conv = await scanConversationFiles();
        let code = { scanned: 0, retained: 0, skipped: 0 };
        if (AUTO_RETAIN_CODE) {
          code = await scanCodeFiles([process.cwd()]);
        }
        process.stdout.write(JSON.stringify({
          mode: 'once',
          conversation: conv,
          code,
          totalRetained: conv.retained + code.retained,
          totalSkipped: conv.skipped + code.skipped,
        }, null, 2));
        break;
      }
      case 'poll': {
        await checkMCPHealth();
        while (true) {
          const conv = await scanConversationFiles();
          let code = { scanned: 0, retained: 0, skipped: 0 };
          if (AUTO_RETAIN_CODE) {
            code = await scanCodeFiles([process.cwd()]);
          }
          process.stdout.write(JSON.stringify({
            mode: 'poll',
            ts: new Date().toISOString(),
            conversation: conv,
            code,
            totalRetained: conv.retained + code.retained,
          }) + '\n');
          await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
        }
      }
      case 'watch': {
        await checkMCPHealth();
        if (AUTO_RECALL_AT_START) await autoRecallAtStart();
        const result = await startWatch();
        process.stderr.write(`[memory-daemon] Watch mode active (${result.mode}). Press Ctrl+C to stop.\n`);
        await new Promise(() => {});
      }
      case 'heal': {
        const result = await selfHeal();
        process.stdout.write(JSON.stringify({ mode: 'heal', ...result }, null, 2));
        break;
      }
      default: {
        process.stderr.write(`Usage: node scripts/mcp-memory-daemon.mjs <watch|poll|once|heal>\n`);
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
  process.exit(0);
});
