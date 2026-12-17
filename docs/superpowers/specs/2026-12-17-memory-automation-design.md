# Ray Sandbox Memory — 100% Automation Design Doc

**File:** `docs/superpowers/specs/2026-12-17-memory-automation-design.md`  
**Status:** Approved (user confirmed hybrid A+B approach)  
**Author:** Agent (with user approval)

---

## 1. Intent and Why

Ray Sandbox Memory currently retains facts via manual `mcp-session-bridge.mjs retain` calls or OpenCode hooks that may not auto-load. A new OpenCode chat cannot recall this chat unless facts were explicitly persisted. The goal is **zero-manual-task memory automation**: every conversation turn, every code edit, every decision is automatically captured into PostgreSQL-backed MCP memory, and every new chat automatically recalls relevant prior context — across OpenCode desktop app, Hermes desktop app, Windsurf, VS Code, and Claude Code.

---

## 2. Goals, Non-Goals, Anti-Goals

### Goals
- **Zero manual retention:** Every assistant turn and user message auto-persists to MCP memory via hooks or daemon.
- **Zero manual recall:** Every new chat auto-loads relevant context from MCP memory at start.
- **Cross-app coverage:** OpenCode, Hermes, VS Code, Cursor, Windsurf, Claude Code all write to and read from the same MCP memory (PostgreSQL).
- **Self-healing:** MCP server restarts if down; offline queue retries on recovery; expired facts purge automatically.
- **Accuracy-first:** Deduplication, confidence scoring, structural AST metadata, and quality evaluation built into every retain/recall cycle.

### Non-Goals
- Replacing PostgreSQL with a different database.
- Building a native VS Code/Cursor/Windsurf extension (daemon watches files instead).
- Real-time collaboration between multiple users (single-user scope).

### Anti-Goals
- Silent data loss on MCP outage (offline queue must persist).
- Duplicate facts cluttering recall (dedup is mandatory).
- Breaking the host app if the daemon crashes (fail-safe: exit code 0, log only).

---

## 3. Constraints

- Node.js builtins only where possible (zero new runtime dependencies).
- MCP server must remain the single source of truth for durable facts.
- Hooks and daemon must both write through `mcp-session-bridge.mjs` → MCP `retain` → PostgreSQL.
- Fail-safe: never throw to the host app; log errors to stderr only.
- Windows-compatible (PowerShell-friendly paths, no Unix-only assumptions).

---

## 4. Approaches Considered

| Approach | Description | Trade-off | Verdict |
|----------|-------------|-----------|---------|
| **A: Auto-completion layer** | Auto-commit session buffer, auto-detect project scope, auto-inject context | Fast to ship, but OpenCode-hook dependent | Included as daemon features |
| **B: Universal daemon** | Watches conversation state files across all editors, auto-retains code edits, self-heals | Requires background process, but covers all apps | **Primary** |
| **C: IDE extensions** | VS Code/Cursor/Windsurf extensions with LSP integration | High value, high build cost, app-specific | Deferred (daemon covers file watching instead) |

**Selected:** Hybrid A+B — daemon as primary automation with auto-commit and auto-detect built in.

---

## 5. Architecture

```
┌─────────────────────────────────────────────────────────────┐
│  Developer Apps (OpenCode, Hermes, VS Code, Cursor, Claude) │
│  └─ writes conversation/code files to disk                  │
└────────────────┬────────────────────────────────────────────┘
                 │ file watcher
                 ▼
┌─────────────────────────────────────────────────────────────┐
│  Memory Daemon (mcp-memory-daemon.mjs)                      │
│  ├─ watch mode: chokidar on conversation dirs               │
│  ├─ poll mode: 30s interval scan                            │
│  ├─ auto-detect project scope (package.json, git root)      │
│  1  │ auto-retain code changes via file watcher + AST       │
│  └─ self-heal: MCP restart, offline queue retry, purge      │
└────────────────┬────────────────────────────────────────────┘
                 │ MCP retain/recall (port 4319)
                 ▼
┌─────────────────────────────────────────────────────────────┐
│  PostgreSQL (facts + metadata JSONB + GIN index)            │
└─────────────────────────────────────────────────────────────┘
```

---

## 6. Parts Decided (as decided)

| Decision | Value | Reason |
|----------|-------|--------|
| Daemon language | Node.js ESM (`.mjs`) | Matches existing codebase, zero new deps |
| File watcher | `chokidar` (already in node_modules) | Cross-platform, battle-tested |
| Project detection | `package.json` + `git rev-parse --show-toplevel` | Already used in `capture-event.mjs` |
| AST parsing | `tree-sitter` via existing `mcp-server/ast-parser.ts` | Already wired into MCP retain handler |
| State dir | `~/.config/opencode/ray-memory-state/` | Already used by `core.mjs` |
| MCP server | `http://localhost:4319/mcp` | Already running, 12 tools |
| Bank | `secondbrainog` | Already configured in `.opencode/mcp.json` |
| Project | `SECOND-BRAIN` | Already configured |
| Tenant | `sandbox-tenant` | Already configured |

---

## 7. What's Left to the Builder (Implementation)

### 7.1 Daemon Enhancements (`scripts/mcp-memory-daemon.mjs`)
- Add OpenCode desktop app state dir detection (`%APPDATA%\OpenCode` or `~/.config/opencode`)
- Add Hermes desktop app state dir detection
- Add VS Code/Cursor/Claude Code state dir detection
- Add file watcher for `.json`, `.jsonl`, `.log`, `.md` conversation files
- Add code file watcher for `.ts`, `.js`, `.tsx`, `.jsx` → auto-retain with `file_path` for AST extraction
- Add project scope auto-detection from `package.json` + `git rev-parse`
- Add self-healing loop: check MCP server health, restart if down, retry offline queue, purge expired facts
- Add `watch`, `poll`, `once` modes (already exists, enhance)

### 7.2 Hook Integration
- OpenCode global hooks.json already created at `C:\Users\kafsh\.config\opencode\hooks.json`
- Ensure hook wrapper reads stdin JSON from OpenCode hook events
- Ensure fallback to daemon if hooks fail

### 7.3 Auto-Recall at Chat Start
- `mcp-auto-recall.mjs summary` runs at OpenCode session start
- Injects prior context as system message or visible summary

### 7.4 Quality & Accuracy
- Use `lib/engine/memory-accuracy.mjs` for dedup, confidence, importance scoring on every retain
- Use `scripts/mcp-memory-quality.mjs` for periodic quality reports

### 7.5 Webhook Delivery
- Use existing webhook system in `lib/store.ts` to notify external systems on `memory.retained`, `observation.changed`

---

## 8. Implementation Order

1. **Daemon core** — project detection + file watchers + cross-app state dirs
2. **Auto-retain code** — filesystem watcher for `.ts`/`.js` → MCP `retain` with `file_path`
3. **Self-healing** — MCP health check + restart + offline queue retry
4. **Auto-recall** — `mcp-auto-recall.mjs summary` at chat start
5. **Quality pipeline** — dedup + confidence on every retain
6. **Webhooks** — fire on retain/consolidate events

---

## 9. Success Metrics

| Metric | Target |
|--------|--------|
| Manual retention commands per chat | 0 |
| Facts auto-retained per conversation turn | 100% |
| New chats with auto-recalled context | 100% |
| Duplicate rate in stored facts | < 5% |
| MCP server uptime (with self-heal) | > 99% |
| Cross-app fact consistency | 100% (single PostgreSQL) |

---

**Next step:** Implement the daemon enhancements (Section 7) starting with cross-app state directory detection and code file watching.