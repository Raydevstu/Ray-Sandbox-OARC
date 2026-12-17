/**
 * scripts/mcp-auto-recall.mjs
 * 
 * Auto-recalls relevant context from Ray Sandbox MCP memory at the start of
 * a new OpenCode chat. Outputs a JSON summary that OpenCode can use to
 * reconstruct prior conversation context.
 *
 * Usage:
 *   node scripts/mcp-auto-recall.mjs --query "Fusion roadmap phase 3" --limit 10
 *   node scripts/mcp-auto-recall.mjs --recent --limit 20
 *
 * Requires MCP server running: http://localhost:4319/mcp
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const MCP_URL = "http://localhost:4319/mcp";
const BANK_ID = "secondbrainog";
const PROJECT_ID = "SECOND-BRAIN";

let client = null;
let transport = null;

async function connect() {
  if (client) return client;
  client = new Client({ name: "opencode-auto-recall", version: "1.0.0" });
  transport = new StreamableHTTPClientTransport(new URL(MCP_URL));
  await client.connect(transport);
  return client;
}

async function close() {
  try { await transport?.close(); } catch {}
  client = null;
  transport = null;
}

async function recall({ query, limit = 10, startDate, endDate }) {
  const c = await connect();
  const args = { bankId: BANK_ID, projectId: PROJECT_ID, query, limit };
  if (startDate) args.start_date = startDate;
  if (endDate) args.end_date = endDate;
  const res = await c.callTool({ name: "recall", arguments: args });
  const text = res.content[0].text;
  const data = JSON.parse(text);
  return data;
}

async function listRecentProjects({ limit = 10 }) {
  const c = await connect();
  const res = await c.callTool({ name: "list_recent_projects", arguments: { limit } });
  return JSON.parse(res.content[0].text);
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
      case "recall": {
        const query = getArg("--query") || "";
        const limit = parseInt(getArg("--limit") || "10");
        const data = await recall({ query, limit });
        console.log(JSON.stringify({ type: "recall", query, facts: data.facts || [], trace: data.trace }, null, 2));
        break;
      }
      case "recent": {
        const limit = parseInt(getArg("--limit") || "10");
        const data = await listRecentProjects({ limit });
        console.log(JSON.stringify({ type: "recent_projects", projects: data }, null, 2));
        break;
      }
      case "summary": {
        // Recall recent code + decision facts
        const [codeData, decisionData] = await Promise.all([
          recall({ query: "code function class structure", limit: 5 }),
          recall({ query: "decision architecture decided", limit: 5 }),
        ]);
        console.log(JSON.stringify({
          type: "summary",
          code_facts: (codeData.facts || []).map((f) => ({ id: f.id, text: f.text, metadata: f.metadata })),
          decision_facts: (decisionData.facts || []).map((f) => ({ id: f.id, text: f.text, metadata: f.metadata })),
        }, null, 2));
        break;
      }
      default:
        console.log("Usage: node scripts/mcp-auto-recall.mjs <recall|recent|summary> [--query '...'] [--limit N]");
        process.exit(1);
    }
  } catch (e) {
    console.error("❌ Auto-recall error:", e.message);
    process.exit(1);
  } finally {
    await close();
  }
})();
