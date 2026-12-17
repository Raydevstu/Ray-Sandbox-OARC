#!/usr/bin/env node
/**
 * scripts/mcp-hook-wrapper.mjs
 * 
 * Universal hook wrapper for Ray Sandbox MCP memory automation.
 * Hook systems (OpenCode, Codex, Hermes, DeepSeek) call this script after
 * each assistant turn. It extracts conversation content from the hook event
 * (stdin JSON or environment variables) and retains it to PostgreSQL via the
 * MCP session bridge.
 *
 * Designed to be fail-safe: if the MCP server is down or the hook event
 * is malformed, the wrapper exits silently without breaking the host.
 *
 * Usage (from any hook system):
 *   node scripts/mcp-hook-wrapper.mjs [--role user|assistant|system] [--tags tag1,tag2] [--file src/file.ts]
 *
 * Environment variables (set by hook system or manually):
 *   RAY_MCP_URL          MCP server URL (default: http://localhost:4319/mcp)
 *   RAY_MCP_TENANT_ID    Tenant ID (default: sandbox-tenant)
 *   RAY_MCP_BANK_ID      Bank ID (default: secondbrainog)
 *   RAY_MCP_PROJECT_ID   Project ID (default: SECOND-BRAIN)
 *   RAY_HOOK_CONTENT     Conversation content (if not in stdin)
 *   RAY_HOOK_ROLE        Message role (default: assistant)
 *   RAY_HOOK_TAGS        Comma-separated tags
 *   RAY_HOOK_FILE_PATH   File path for structural code parsing (.ts/.js)
 *
 * Hook event stdin (JSON):
 *   { "content": "...", "role": "assistant", "tags": [...], "file_path": "..." }
 *   { "hook_event_name": "Stop", "content": "...", ... }
 *   { "message": { "content": "...", "role": "..." }, ... }
 */

import { execFile } from 'node:child_process';
import process from 'node:process';

const SCRIPT = process.env.RAY_MCP_BRIDGE_SCRIPT ?? 'scripts/mcp-session-bridge.mjs';
const PROJECT_ROOT = process.env.RAY_PROJECT_ROOT ?? process.cwd();

const MCP_URL = process.env.RAY_MCP_URL ?? 'http://localhost:4319/mcp';
const TENANT_ID = process.env.RAY_MCP_TENANT_ID ?? 'sandbox-tenant';
const BANK_ID = process.env.RAY_MCP_BANK_ID ?? 'secondbrainog';
const PROJECT_ID = process.env.RAY_MCP_PROJECT_ID ?? 'SECOND-BRAIN';

// Parse command-line args (--key value or --key=value)
const args = process.argv.slice(2);
function getArg(name) {
  const eq = args.find((a) => a.startsWith(`${name}=`));
  if (eq) return eq.slice(`${name}=`.length);
  const idx = args.indexOf(`--${name}`);
  if (idx >= 0 && idx + 1 < args.length) return args[idx + 1];
  return undefined;
}

const CLI_ROLE = getArg('--role');
const CLI_TAGS = getArg('--tags');
const CLI_FILE = getArg('--file');

// Read hook event from stdin (if available)
async function readStdin() {
  return new Promise((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => { data += chunk; });
    process.stdin.on('end', () => resolve(data));
    // Don't block forever if stdin is not a pipe
    setTimeout(() => resolve(data), 200);
  });
}

// Extract content from hook event (supports multiple formats)
function extractContent(event) {
  if (!event || typeof event !== 'object') return undefined;

  // Direct content field
  if (event.content && typeof event.content === 'string' && event.content.trim()) {
    return event.content;
  }

  // Nested message content
  if (event.message && typeof event.message === 'object') {
    if (event.message.content && typeof event.message.content === 'string' && event.message.content.trim()) {
      return event.message.content;
    }
    if (event.message.text && typeof event.message.text === 'string' && event.message.text.trim()) {
      return event.message.text;
    }
  }

  // Nested payload/data/context
  for (const key of ['payload', 'data', 'context']) {
    if (event[key] && typeof event[key] === 'object') {
      if (event[key].content && typeof event[key].content === 'string' && event[key].content.trim()) {
        return event[key].content;
      }
      if (event[key].text && typeof event[key].text === 'string' && event[key].text.trim()) {
        return event[key].text;
      }
    }
  }

  return undefined;
}

// Extract role from hook event
function extractRole(event, fallback) {
  if (event && typeof event === 'object') {
    if (event.role && typeof event.role === 'string') return event.role;
    if (event.message && typeof event.message === 'object' && event.message.role) {
      return event.message.role;
    }
  }
  return fallback;
}

// Extract tags from hook event
function extractTags(event) {
  if (!event || typeof event !== 'object') return [];
  if (Array.isArray(event.tags)) return event.tags;
  if (event.tags && typeof event.tags === 'string') return event.tags.split(',').map((t) => t.trim()).filter(Boolean);
  return [];
}

// Extract file_path from hook event
function extractFilePath(event) {
  if (!event || typeof event !== 'object') return undefined;
  if (event.file_path && typeof event.file_path === 'string') return event.file_path;
  if (event.filePath && typeof event.filePath === 'string') return event.filePath;
  if (event.message && typeof event.message === 'object') {
    if (event.message.file_path) return event.message.file_path;
    if (event.message.filePath) return event.message.filePath;
  }
  return undefined;
}

async function main() {
  const role = CLI_ROLE || process.env.RAY_HOOK_ROLE || 'assistant';
  const tagsRaw = CLI_TAGS || process.env.RAY_HOOK_TAGS || '';
  const tags = tagsRaw ? tagsRaw.split(',').map((t) => t.trim()).filter(Boolean) : [];
  const filePath = CLI_FILE || process.env.RAY_HOOK_FILE_PATH || undefined;
  const envContent = process.env.RAY_HOOK_CONTENT;

  // Read hook event from stdin
  const stdinRaw = await readStdin();
  let event = {};
  try {
    event = stdinRaw.trim() ? JSON.parse(stdinRaw) : {};
  } catch {
    event = { parse_error: true, raw: stdinRaw.slice(0, 200) };
  }

  // Determine content: CLI/env > stdin event > fallback
  let content = envContent || extractContent(event) || '';

  if (!content || !content.trim()) {
    // Fail-safe: no content to retain, exit silently
    process.exit(0);
  }

  // Build arguments for the MCP session bridge
  const bridgeArgs = [
    SCRIPT,
    'retain',
    '--content=' + content.replace(/"/g, '\\"'),
    '--role=' + role,
  ];
  if (tags.length > 0) bridgeArgs.push('--tags=' + tags.join(','));
  if (filePath) bridgeArgs.push('--file=' + filePath);

  // Add MCP environment variables for the bridge
  const env = { ...process.env, RAY_MCP_URL: MCP_URL, RAY_MCP_TENANT_ID: TENANT_ID, RAY_MCP_BANK_ID: BANK_ID, RAY_MCP_PROJECT_ID: PROJECT_ID };

  try {
    await new Promise((resolve, reject) => {
      const child = execFile('node', bridgeArgs, { env, cwd: PROJECT_ROOT, timeout: 15000 }, (error, stdout, stderr) => {
        if (error) {
          // Fail-safe: log to stderr but don't break the host
          process.stderr.write(`[ray-memory-hook] retain failed: ${error.message}\n`);
          if (stderr) process.stderr.write(stderr.toString().slice(0, 500));
          resolve(); // Don't reject - fail-safe
        } else {
          if (stdout) process.stdout.write(stdout.toString());
          if (stderr) process.stderr.write(stderr.toString().slice(0, 500));
          resolve();
        }
      });
    });
  } catch (err) {
    // Fail-safe: never break the host
    process.stderr.write(`[ray-memory-hook] wrapper error: ${err.message}\n`);
  }
}

main().catch((err) => {
  // Fail-safe: never break the host
  process.stderr.write(`[ray-memory-hook] fatal: ${err.message}\n`);
  process.exit(0);
});
