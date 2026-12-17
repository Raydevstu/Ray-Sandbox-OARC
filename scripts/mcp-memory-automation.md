# 🤖 Ray Sandbox MCP Memory — Full Automation Guide

This package wires OpenCode to the Ray Sandbox MCP memory server so that **every
chat automatically retains facts and recalls prior context** via PostgreSQL-backed
MCP tools (`retain` / `recall`). Once wired, new chats can answer questions about
past sessions without manual re-entry.

---

## 📁 Files Created

| File | Purpose |
|------|---------|
| `scripts/mcp-session-bridge.mjs` | Auto-retains conversation turns to MCP `retain` (PostgreSQL) |
| `scripts/mcp-auto-recall.mjs` | Auto-recalls context at session start via MCP `recall` |
| `.opencode/mcp.json` | OpenCode MCP server config (already exists) |

---

## 🔧 Prerequisites

All must be running before automation works:

1. **PostgreSQL** (Docker): `docker compose up -d` (port 5434)
2. **MCP Server**: `cd mcp-server && MCP_TRANSPORT=http APEX_DATABASE_URL="..." APEX_ALLOW_DEV_PRINCIPAL=true npm run mcp:http` (port 4319)
3. **OpenCode**: launched with `.opencode/mcp.json` present

Verify MCP is reachable:
```bash
curl -s -X POST http://localhost:4319/mcp \
  -H "Content-Type: application/json" \
  -H "x-dev-tenant-id: sandbox-tenant" \
  -H "x-dev-subject: opencode" \
  -H "x-dev-scopes: memory:read memory:write events:write" \
  -H "x-dev-bank-id: secondbrainog" \
  -H "x-dev-project-id: SECOND-BRAIN" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```

---

## 🚀 Full Automation Workflow

### 1. Start all services (one-time per machine)

```powershell
# Terminal 1: PostgreSQL (Docker)
cd "D:\Projects\RAY SANDBOX OWEN\hindsight-memory-slice"
docker compose up -d

# Terminal 2: MCP Server
cd mcp-server
$env:MCP_TRANSPORT="http"
$env:APEX_DATABASE_URL="postgresql://hindsight:hindsight_local_only@127.0.0.1:5434/hindsight"
$env:APEX_ALLOW_DEV_PRINCIPAL="true"
npm run mcp:http
# → http://localhost:4319/mcp

# Terminal 3: OpenCode
cd "D:\Projects\RAY SANDBOX OWEN\hindsight-memory-slice"
opencode
```

OpenCode auto-discovers `hindsight-fusion` from `.opencode/mcp.json`.

---

### 2. Auto-Retain: Save Facts During Conversation

At the end of any significant turn, run the bridge to persist to PostgreSQL:

```powershell
# Retain a general fact
node scripts/mcp-session-bridge.mjs retain --content "We decided to use Postgres for analytics because of JSONB support." --role "assistant" --tags "decision,postgres,analytics"

# Retain code with AST parsing (triggers tree-sitter structural extraction)
node scripts/mcp-session-bridge.mjs retain-code --content "function calculateMetrics(userId: string): Promise<number> { ... }" --file "src/analytics.ts" --tags "code,function"

# Batch retain from a JSON file (end-of-session summary)
Get-Content session-summary.json | node scripts/mcp-session-bridge.mjs retain-batch
```

These writes go to **PostgreSQL** via MCP, so any future chat can recall them.

---

### 3. Auto-Recall: Load Context at Chat Start

When starting a new chat, recall prior context before answering:

```powershell
# Recall by topic
node scripts/mcp-auto-recall.mjs recall --query "Fusion roadmap phase 3 structural edges" --limit 10

# Get a summary of recent code + decision facts
node scripts/mcp-auto-recall.mjs summary

# List recent projects
node scripts/mcp-auto-recall.mjs recent --limit 10
```

Output is JSON — pipe it into OpenCode's context or use it to reconstruct prior state.

---

## 🔄 Complete Automation Loop (Recommended)

Add this to your session workflow:

```
1. Start chat → run: node scripts/mcp-auto-recall.mjs summary
   ↳ Reconstructs prior context from PostgreSQL
2. Work normally → retain key decisions as they happen:
   ↳ node scripts/mcp-session-bridge.mjs retain --content "..." --tags "decision"
3. End of session → batch retain summary:
   ↳ Get-Content session-summary.json | node scripts/mcp-session-bridge.mjs retain-batch
4. Next chat → step 1 repeats with full context
```

---

## 📊 What Gets Stored in PostgreSQL

Each `retain` call writes to the `facts` table:

| Column | Source |
|--------|--------|
| `id` | Auto-generated `fact-<timestamp>` |
| `tenant_id` | `sandbox-tenant` (from `.opencode/mcp.json`) |
| `bank_id` | `secondbrainog` |
| `claim` | Your content text |
| `confidence` | 0.6 (world network) or 0.9 (explicit) |
| `created_at` | Timestamp of retain |
| `project_id` | `SECOND-BRAIN` |
| `metadata` | `{"structural_nodes": [...]}` for code files |

The `metadata` column includes AST structural nodes (functions, classes, imports, variables) extracted via tree-sitter when `file_path` ends in `.ts`/`.js`.

---

## 🧪 Verification

After wiring, test end-to-end:

```powershell
# 1. Retain via MCP
node scripts/mcp-session-bridge.mjs retain --content "Test automation fact: we use Redis for caching." --tags "automation,test"

# 2. Recall via MCP
node scripts/mcp-auto-recall.mjs recall --query "Redis caching" --limit 5

# 3. Verify the fact appears in results
```

Both should succeed and return the retained fact.

---

## ⚠️ Notes

- The MCP server must be running for retain/recall to work. If it's down, the bridge scripts will fail with connection errors.
- `.opencode/mcp.json` uses dev principal auth (`x-dev-*` headers) — suitable for local development only.
- For production, replace dev headers with proper JWT/auth tokens.
- OpenCode's native `memory` tool is **separate** from this MCP bridge. Use the MCP bridge for PostgreSQL-persisted, cross-chat recall.
