/**
 * scripts/mcp-session-bridge.mjs
 * 
 * Auto-retains OpenCode conversation turns to Ray Sandbox MCP memory (PostgreSQL).
 * Call this at the end of each significant conversation turn to persist facts
 * so future chats can recall them via MCP `recall`.
 *
 * Usage (from OpenCode shell or Node):
 *   node scripts/mcp-session-bridge.mjs retain --content "..." --role "user" --tags "phase3,decision"
 *
 * Requires MCP server running: http://localhost:4319/mcp
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const MCP_URL = "http://localhost:4319/mcp";
const BANK_ID = "secondbrainog";
const PROJECT_ID = "SECOND-BRAIN";
const TENANT_ID = "sandbox-tenant";

let client = null;
let transport = null;

async function connect() {
  if (client) return client;
  client = new Client({ name: "opencode-session-bridge", version: "1.0.0" });
  transport = new StreamableHTTPClientTransport(new URL(MCP_URL));
  await client.connect(transport);
  return client;
}

async function close() {
  try { await transport?.close(); } catch {}
  client = null;
  transport = null;
}

/**
 * Retain a conversation fact to MCP memory (PostgreSQL).
 */
async function retain({ content, role = "user", tags = [], filePath = null, scopes = {} }) {
  const c = await connect();
  const args = {
    bankId: BANK_ID,
    projectId: PROJECT_ID,
    content,
    speaker: role,
    tags,
    file_path: filePath || undefined,
    ...scopes,
  };
  // Remove undefined values
  Object.keys(args).forEach((k) => args[k] === undefined && delete args[k]);

  const res = await c.callTool({ name: "retain", arguments: args });
  const text = res.content[0].text;
  console.log(`✅ Retained: ${text}`);
  return res;
}

/**
 * Retain a code fact with AST parsing (triggers tree-sitter).
 */
async function retainCode({ content, filePath, tags = [], scopes = {} }) {
  return retain({ content, role: "assistant", tags: ["code", ...tags], filePath, scopes });
}

/**
 * Batch retain multiple facts (e.g., end-of-session summary).
 */
async function retainBatch(facts) {
  const results = [];
  for (const f of facts) {
    try { results.push(await retain(f)); } catch (e) { console.error("❌ Retain failed:", e.message); }
  }
  return results;
}

const [cmd, ...rest] = process.argv.slice(2);

/** Parse --key value or --key=value from argv */
function getArg(name) {
  const eq = rest.find((a) => a.startsWith(`${name}=`));
  if (eq) return eq.slice(`${name}=`.length);
  const idx = rest.indexOf(`--${name}`);
  if (idx >= 0 && idx + 1 < rest.length) return rest[idx + 1];
  return undefined;
}

(async () => {
  try {
    switch (cmd) {
      case "retain": {
        const content = getArg("--content") || process.env.CONTENT || "";
        const role = getArg("--role") || "user";
        const tagsRaw = getArg("--tags");
        const tags = tagsRaw ? tagsRaw.split(",") : [];
        const filePath = getArg("--file");
        if (!content) throw new Error("Usage: node scripts/mcp-session-bridge.mjs retain --content '...' --role 'user' --tags 'tag1,tag2'");
        await retain({ content, role, tags, filePath });
        break;
      }
      case "retain-code": {
        const content = getArg("--content") || "";
        const filePath = getArg("--file");
        const tagsRaw = getArg("--tags");
        const tags = tagsRaw ? tagsRaw.split(",") : [];
        if (!content || !filePath) throw new Error("Usage: node scripts/mcp-session-bridge.mjs retain-code --content '...' --file 'src/file.ts' --tags 'tag1,tag2'");
        await retainCode({ content, filePath, tags });
        break;
      }
      case "retain-batch": {
        // Read JSON from stdin
        const input = await new Promise((res) => {
          let data = "";
          process.stdin.on("data", (c) => (data += c));
          process.stdin.on("end", () => res(data));
        });
        const facts = JSON.parse(input);
        await retainBatch(facts);
        break;
      }
      default:
        console.log("Usage: node scripts/mcp-session-bridge.mjs <retain|retain-code|retain-batch> [options]");
        process.exit(1);
    }
  } catch (e) {
    console.error("❌ Bridge error:", e.message);
    process.exit(1);
  } finally {
    await close();
  }
})();
