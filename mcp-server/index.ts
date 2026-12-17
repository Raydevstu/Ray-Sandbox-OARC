import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { ListToolsRequestSchema, CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { Pool } from "pg";
import { createServer } from "http";
import type { IncomingHttpHeaders } from "http";
import * as chrono from "chrono-node";

const pool = process.env.APEX_DATABASE_URL ? new Pool({ connectionString: process.env.APEX_DATABASE_URL }) : null;

/* ---------------- deterministic NLP (mirrors lib/engine/nlp.ts) ---------------- */

const STOPWORDS = new Set(
  "the a an and or but if then than that this these those of to in on for with without from at by is are was were be been being i you he she it we they me him her us them my your his its our their do does did done have has had having will would can could should may might must not no yes so as about into over after before during between".split(" ")
);

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s'-]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length > 1 && !STOPWORDS.has(t));
}

export function hash32(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function embed(text: string): Float32Array {
  const v = new Float32Array(128);
  const tokens = tokenize(text);
  for (const tok of tokens) {
    const h = hash32(tok);
    const idx = h % 128;
    const sign = (h >>> 16) & 1 ? 1 : -1;
    v[idx] += sign;
    const idx2 = (h >>> 8) % 128;
    v[idx2] += sign * 0.35;
  }
  let norm = 0;
  for (let i = 0; i < 128; i++) norm += v[i] * v[i];
  norm = Math.sqrt(norm) || 1;
  for (let i = 0; i < 128; i++) v[i] /= norm;
  return v;
}

/* ---------------- PII / secret redaction ---------------- */

const SECRET_KEY = /(token|secret|password|api[-_]?key|authorization|credential)/i;

/** redact values of keys that look like secrets: "api_key=sk-123" -> "api_key=[REDACTED_SECRET]" */
export function redactContentString(text: string): string {
  return text.replace(
    /((?:^|[\s;,])([A-Za-z_][A-Za-z0-9_]*)\s*[:=]\s*)([^\s;,]+)/gi,
    (_match, prefix, key, value) => {
      if (SECRET_KEY.test(key)) return `${prefix}[REDACTED_SECRET]`;
      return prefix + value;
    }
  );
}

/* ---------------- network classification ---------------- */

const OPINION_CUES =
  /\b(i think|i believe|in my view|i feel|prefers?|prefer|love[sd]?|hate[sd]?|best|better|worse|should|opinion|favorite|favourite)\b/i;
const EXPERIENCE_CUES = /\b(^|\.\s*)(i |we )(recommended|suggested|helped|told|advised|built|created|ran|used|tried|decided|chose|picked|answered|asked|showed|sent|wrote)\b/i;

function classifyNetwork(text: string, speaker: "user" | "assistant"): "world" | "experience" | "opinion" {
  if (speaker === "assistant" || EXPERIENCE_CUES.test(text)) return "experience";
  if (OPINION_CUES.test(text)) return "opinion";
  return "world";
}

function initialConfidence(text: string): number {
  let c = 0.55;
  if (/\b(strongly|definitely|absolutely|always)\b/i.test(text)) c += 0.2;
  if (/\b(maybe|perhaps|probably|might|sometimes)\b/i.test(text)) c -= 0.15;
  if (/\bbecause\b/i.test(text)) c += 0.1;
  return Math.min(0.95, Math.max(0.2, c));
}

export function cosine(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot;
}

/* ---------------- entity extraction ---------------- */

const ENTITY_BLACKLIST = new Set([
  "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday",
  "January", "February", "March", "April", "May", "June", "July", "August",
  "September", "October", "November", "December", "I", "The", "This", "That",
  "They", "She", "He", "We", "You", "It", "But", "And", "So", "Because",
  "User", "Assistant", "System",
]);

export function extractEntities(text: string): string[] {
  const found = new Set<string>();
  const caps = text.match(/\b([A-Z][a-zA-Z0-9]*(?:\s+[A-Z][a-zA-Z0-9]*)*)\b/g) ?? [];
  for (const c of caps) {
    const first = c.split(" ")[0];
    if (ENTITY_BLACKLIST.has(first)) {
      const rest = c.split(" ").slice(1).join(" ");
      if (rest) found.add(rest);
      continue;
    }
    found.add(c);
  }
  const quoted = text.match(/"([^"]{2,40})"/g) ?? [];
  for (const qstr of quoted) found.add(qstr.replace(/"/g, ""));
  const tech = text.match(
    /\b(python|javascript|typescript|react|vue|rust|golang|postgres|postgresql|redis|valkey|docker|kubernetes|tensorflow|pytorch|pandas|nextjs|tailwind)\b/gi
  ) ?? [];
  for (const t of tech) found.add(t.charAt(0).toUpperCase() + t.slice(1).toLowerCase());
  return [...found].slice(0, 8);
}

export function buildBm25(docs: string[]) {
  const tokenized = docs.map(tokenize);
  const df = new Map<string, number>();
  let total = 0;
  for (const d of tokenized) {
    total += d.length;
    for (const t of new Set(d)) df.set(t, (df.get(t) ?? 0) + 1);
  }
  const avgdl = total / Math.max(1, tokenized.length);
  const N = tokenized.length;
  return (docIdx: number, query: string) => {
    const doc = tokenized[docIdx];
    if (!doc || doc.length === 0) return 0;
    const tf = new Map<string, number>();
    for (const t of doc) tf.set(t, (tf.get(t) ?? 0) + 1);
    const q = tokenize(query);
    let score = 0;
    const k1 = 1.4, b = 0.75;
    for (const term of new Set(q)) {
      const f = tf.get(term) ?? 0;
      if (f === 0) continue;
      const dfTerm = df.get(term) ?? 1;
      const idf = Math.log(1 + (N - dfTerm + 0.5) / (dfTerm + 0.5));
      score += (idf * f * (k1 + 1)) / (f + k1 * (1 - b + b * (doc.length / avgdl)));
    }
    return score;
  };
}

/* ---------------- in-memory fact model ---------------- */

interface Fact {
  id: string;
  bankId: string;
  text: string;
  confidence: number;
  entities: string[];
  occurredStart: string | null;
  mentionedAt: string;
  tokens: number;
  tags: string[];
  categories: string[];
  scopes: Record<string, string | null>;
  metadata: Record<string, string>;
}

function rowToFact(row: any): Fact {
  const text = String(row.claim ?? row.text ?? "");
  return {
    id: String(row.id ?? ""),
    bankId: String(row.bank_id ?? row.bankId ?? "default"),
    text,
    confidence: Number(row.confidence ?? 0.5),
    entities: [],
    occurredStart: row.created_at ?? null,
    mentionedAt: row.created_at ?? new Date().toISOString(),
    tokens: Math.max(1, Math.ceil(text.length / 4)),
    tags: [],
    categories: row.category ? [String(row.category)] : [],
    scopes: { userId: null, agentId: null, appId: null, projectId: String(row.project_id ?? null) },
    metadata: (row.metadata as Record<string, string>) ?? {},
  };
}

function parseTemporalWindow(query: string, now = new Date()): { start: Date; end: Date } | null {
  const q = query.toLowerCase();
  const startOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  if (/\b(today)\b/.test(q)) return { start: startOf(now), end: new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59) };
  if (/\b(yesterday)\b/.test(q)) { const s = new Date(now); s.setDate(s.getDate() - 1); return { start: startOf(s), end: new Date(s.getFullYear(), s.getMonth(), s.getDate(), 23, 59) }; }
  if (/\b(last|past)\s+week\b/.test(q)) { const e = new Date(now); e.setDate(e.getDate() - 1); const s = new Date(e); s.setDate(s.getDate() - 7); return { start: startOf(s), end: e }; }
  if (/\b(last|past)\s+(30\s*days|month)\b/.test(q)) { const e = new Date(now); const s = new Date(e); s.setDate(s.getDate() - 30); return { start: startOf(s), end: e }; }
  const yearOnly = q.match(/\bin\s+(20\d{2})\b/);
  if (yearOnly) { const y = parseInt(yearOnly[1]); return { start: new Date(y, 0, 1), end: new Date(y, 11, 31, 23, 59) }; }
  if (/\b(last|past)\s+(\d+)\s*(days?|weeks?|months?)\b/.test(q)) {
    const m = q.match(/\b(last|past)\s+(\d+)\s*(days?|weeks?|months?)\b/)!;
    const n = parseInt(m[2]);
    const e = new Date(now);
    const s = new Date(now);
    if (m[3].startsWith("day")) s.setDate(s.getDate() - n);
    else if (m[3].startsWith("week")) s.setDate(s.getDate() - n * 7);
    else s.setMonth(s.getMonth() - n);
    return { start: startOf(s), end: e };
  }
  return null;
}

/* ---------------- hybrid recall ---------------- */

function hybridRecall(facts: Fact[], query: string, limit: number): { facts: Fact[]; trace: string } {
  const now = new Date();
  const qEmb = embed(query);
  const bm25 = buildBm25(facts.map((f) => f.text));
  const temporalWindow = parseTemporalWindow(query, now);
  const qTokens = new Set(tokenize(query));

  const scored = facts.map((f, i) => {
    const sem = cosine(qEmb, embed(f.text));
    const kw = bm25(i, query);
    let tempBoost = 1;
    if (temporalWindow && f.occurredStart) {
      const fs = new Date(f.occurredStart).getTime();
      if (fs >= temporalWindow.start.getTime() && fs <= temporalWindow.end.getTime()) tempBoost = 1.5;
    }
    const entityOverlap = f.entities.filter((e) => qTokens.has(e.toLowerCase())).length;
    const entityBoost = entityOverlap > 0 ? 1 + entityOverlap * 0.2 : 1;
    const recency = 1 - Math.min(Math.max(now.getTime() - new Date(f.mentionedAt).getTime(), 0) / (365 * 24 * 3600 * 1000), 1);
    const base = sem * 0.4 + kw * 0.4 + recency * 0.2;
    return { f, score: base * tempBoost * entityBoost, sem, kw, tempBoost, entityBoost };
  });

  // RRF-style fusion: rank by score, take top-N
  const ranked = scored.sort((a, b) => b.score - a.score);
  const selected: Fact[] = [];
  let used = 0;
  const maxTokens = limit * 100; // rough token budget
  for (const s of ranked) {
    if (selected.length >= limit) break;
    if (used + s.f.tokens > maxTokens && selected.length > 0) continue;
    selected.push(s.f);
    used += s.f.tokens;
  }
  if (selected.length === 0 && ranked.length > 0) selected.push(ranked[0].f);

  const trace = `hybrid: semantic+bm25+temporal+entity, ${facts.length} candidates, ${selected.length} selected`;
  return { facts: selected, trace };
}

/* ---------------- observation consolidation ---------------- */

export interface ObservationEvidence {
  fact_id: string;
  quote: string;
  timestamp: string;
}

export interface ObservationHistoryEntry {
  timestamp: string;
  change_type: "created" | "refined" | "contradicted" | "strengthened";
  reason: string;
}

export interface Observation {
  id: string;
  topic: string;
  summary: string;
  evidence: ObservationEvidence[];
  proof_count: number;
  created_at: string;
  updated_at: string;
  history: ObservationHistoryEntry[];
}

export interface ConsolidationResult {
  observations_created: number;
  observations_updated: number;
  facts_merged: number;
  observations: Observation[];
}

/**
 * Pure consolidation: groups facts by primary entity and merges them into
 * evidence-grounded observations. Rule: refined, not overwritten.
 * No database side effects — testable without PostgreSQL.
 */
export function consolidateFacts(facts: Fact[]): ConsolidationResult {
  const byEntity = new Map<string, Fact[]>();
  for (const f of facts) {
    const ents = extractEntities(f.text);
    const key = ents.length > 0 ? ents[0].toLowerCase() : "general";
    if (!byEntity.has(key)) byEntity.set(key, []);
    byEntity.get(key)!.push(f);
  }

  const now = new Date().toISOString();
  let observationsCreated = 0;
  let observationsUpdated = 0;
  let factsMerged = 0;
  const observations: Observation[] = [];

  for (const [topic, groupFacts] of byEntity) {
    const sorted = [...groupFacts].sort((a, b) => b.confidence - a.confidence);
    const evidence: ObservationEvidence[] = groupFacts.map((f) => ({
      fact_id: f.id,
      quote: f.text.slice(0, 140),
      timestamp: f.mentionedAt,
    }));
    const primary = sorted[0];
    // Refined, not overwritten: primary fact leads the summary, remaining facts are appended as supporting evidence.
    const summary =
      groupFacts.length === 1
        ? primary.text
        : `${primary.text} Additionally: ${sorted.slice(1).map((f) => f.text.slice(0, 100)).join(" · ")}`;
    observations.push({
      id: `obs_${topic}_${Date.now()}`,
      topic,
      summary,
      evidence,
      proof_count: groupFacts.length,
      created_at: now,
      updated_at: now,
      history: [
        { timestamp: now, change_type: "created", reason: `Initial consolidation from ${groupFacts.length} fact(s).` },
      ],
    });
    factsMerged += groupFacts.length;
    observationsCreated++;
  }

  return {
    observations_created: observationsCreated,
    observations_updated: observationsUpdated,
    facts_merged: factsMerged,
    observations,
  };
}

/* ---------------- MCP server ---------------- */

/**
 * Builds a fresh MCP Server instance with all tool handlers registered.
 * A new instance is created per HTTP transport connection because the MCP SDK
 * Server can only be bound to one transport (calling connect() twice throws).
 * The DB pool is shared module-wide (module-level `pool`).
 */
function createMcpServer(): Server {
  const s = new Server(
    { name: "hindsight-memory", version: "1.0.0" },
    { capabilities: { tools: {} } }
  );

  s.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      { name: "retain", description: "Store a memory fact", inputSchema: { type: "object", properties: { content: { type: "string" }, bankId: { type: "string" }, userId: { type: "string" }, file_path: { type: "string", description: "Optional file path for structural code parsing" } }, required: ["content"] } },
      { name: "recall", description: "Search memories using 4-arm retrieval. Supports natural language time queries (e.g., \"last week\", \"in 2023\"). Supports hierarchical scope filters: sessionId, agentId, userId, memoryTier, crossSession.", inputSchema: { type: "object", properties: { query: { type: "string" }, bankId: { type: "string" }, projectId: { type: "string" }, userId: { type: "string" }, limit: { type: "number" }, start_date: { type: "string", description: "Inclusive start date (ISO 8601) for temporal filtering" }, end_date: { type: "string", description: "Exclusive end date (ISO 8601) for temporal filtering" }, sessionId: { type: "string", description: "Filter by specific session" }, agentId: { type: "string", description: "Filter by agent identity" }, memoryTier: { type: "string", enum: ["core", "archival", "recall"], description: "Filter by memory tier" }, crossSession: { type: "boolean", description: "Aggregate across sessions for user-level memory" } }, required: ["query"] } },
      { name: "list_banks", description: "List all memory banks", inputSchema: { type: "object", properties: {} } },
      { name: "create_bank", description: "Create a new memory bank", inputSchema: { type: "object", properties: { name: { type: "string" }, background: { type: "string" } }, required: ["name"] } },
      { name: "reflect", description: "Reflect on stored memories", inputSchema: { type: "object", properties: { bankId: { type: "string" }, limit: { type: "number" } } } },
      { name: "context_pack", description: "Build 1500-token distilled context pack from facts", inputSchema: { type: "object", properties: { task: { type: "string" }, query: { type: "string" }, facts: { type: "string" } }, required: ["query", "facts"] } },
      { name: "consolidate", description: "Merge related facts into evidence-grounded observations with proof counts and refinement history (refined, not overwritten).", inputSchema: { type: "object", properties: { bankId: { type: "string" }, dedupThreshold: { type: "number" } }, required: ["bankId"] } },
      { name: "list_observations", description: "Read-only: Retrieve consolidated observations for a bank, including proof counts, evidence quotes, and refinement history.", inputSchema: { type: "object", properties: { bankId: { type: "string" }, topic: { type: "string" }, minProofCount: { type: "number" } }, required: ["bankId"] } },
      { name: "decay", description: "Apply age-based confidence decay to old facts in a bank", inputSchema: { type: "object", properties: { bankId: { type: "string" }, staleDays: { type: "number" } }, required: ["bankId"] } },
      { name: "get_last_project", description: "Get the most recently active project with session details", inputSchema: { type: "object", properties: {} } },
      { name: "list_recent_projects", description: "List recently active projects ordered by last activity", inputSchema: { type: "object", properties: { limit: { type: "number" } } } },
      // --- NEW: Temporal Knowledge Graph Tools ---
      { name: "search_graph", description: "Hybrid search over facts + entities + relationships (BM25 + semantic + graph traversal). Supports hierarchical scope filters: sessionId, agentId, userId, crossSession.", inputSchema: { type: "object", properties: { query: { type: "string" }, bankId: { type: "string" }, projectId: { type: "string" }, limit: { type: "number" }, weights: { type: "object", properties: { bm25: { type: "number" }, semantic: { type: "number" }, graph: { type: "number" } } }, tiers: { type: "array", items: { type: "string", enum: ["core", "archival", "recall"] } }, entity_types: { type: "array", items: { type: "string" } }, relation_types: { type: "array", items: { type: "string" } }, valid_at: { type: "string", description: "Point-in-time query (ISO 8601)" }, sessionId: { type: "string", description: "Filter by specific session" }, agentId: { type: "string", description: "Filter by agent identity" }, userId: { type: "string", description: "Filter by user identity" }, crossSession: { type: "boolean", description: "Aggregate across sessions for user-level memory" } }, required: ["query"] } },
      { name: "cross_session_recall", description: "Aggregate recall across sessions for a user (cross-session user memory).", inputSchema: { type: "object", properties: { query: { type: "string" }, bankId: { type: "string" }, userId: { type: "string" }, projectId: { type: "string" }, agentId: { type: "string" }, memoryTier: { type: "string", enum: ["core", "archival", "recall"] }, limit: { type: "number" } }, required: ["query", "userId"] } },
      { name: "get_entity", description: "Get entity with all facts, relationships, and temporal evolution.", inputSchema: { type: "object", properties: { entity_id: { type: "string" }, bankId: { type: "string" }, include_relationships: { type: "boolean" }, hops: { type: "number" } }, required: ["entity_id"] } },
      { name: "get_relationships", description: "Get relationships for entity/entities with filters.", inputSchema: { type: "object", properties: { entity_ids: { type: "array", items: { type: "string" } }, bankId: { type: "string" }, relation_types: { type: "array", items: { type: "string" } }, valid_at: { type: "string" } }, required: ["entity_ids"] } },
      { name: "save_checkpoint", description: "Save full agent state for deterministic replay.", inputSchema: { type: "object", properties: { session_id: { type: "string" }, turn_number: { type: "number" }, state: { type: "object" }, bankId: { type: "string" }, projectId: { type: "string" } }, required: ["session_id", "turn_number", "state"] } },
      { name: "load_checkpoint", description: "Load agent state from checkpoint.", inputSchema: { type: "object", properties: { session_id: { type: "string" }, turn_number: { type: "number" }, bankId: { type: "string" }, projectId: { type: "string" } }, required: ["session_id", "turn_number"] } },
    ],
  }));

  s.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;
  const a = (args ?? {}) as Record<string, unknown>;
  try {
    if (name === "retain") {
      if (!pool) return { content: [{ type: "text", text: "PostgreSQL not configured. Set APEX_DATABASE_URL." }] };
      const factId = `fact-${Date.now()}`;
      const tenantId = process.env.APEX_AUDIT_TENANT_ID ?? "sandbox-tenant";
      const now = new Date().toISOString();
      const speaker = (a.speaker ?? "user") as "user" | "assistant";
      const rawContent = String(a.content ?? "");
      // 1) PII / secret redaction before storage
      const redacted = redactContentString(rawContent);
      // 2) network classification → confidence
      const network = classifyNetwork(redacted, speaker);
      const confidence = network === "opinion" ? initialConfidence(redacted) : 0.6;
      // 3) entity extraction (computed for future schema; not persisted until columns exist)
      const _entities = extractEntities(redacted);
      // 4) structural code parsing (optional, fail-safe)
      let structuralNodes: any[] = [];
      const filePath = String(a.file_path ?? "");
      if (filePath.endsWith(".ts") || filePath.endsWith(".js")) {
        try {
          const { parseCodeStructure } = await import("./ast-parser.js");
          const language = filePath.endsWith(".ts") ? "typescript" : "javascript";
          structuralNodes = parseCodeStructure(redacted, language);
        } catch {
          // tree-sitter not available — structural nodes stay empty
        }
      }
      const metadataPayload = JSON.stringify({ structural_nodes: structuralNodes });
      await pool.query(
        `INSERT INTO facts (id, tenant_id, bank_id, revision, claim, confidence, created_at, project_id, metadata) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [factId, tenantId, a.bankId ?? "default", 1, redacted, confidence, now, null, metadataPayload]
      );
      return { content: [{ type: "text", text: `Retained: ${factId} (network=${network}, confidence=${confidence.toFixed(2)}, entities=${_entities.join(",") || "none"}, structural_nodes=${structuralNodes.length})` }] };
    }
    if (name === "recall") {
      if (!pool) return { content: [{ type: "text", text: "PostgreSQL not configured." }] };
      const bankId = String(a.bankId ?? "default");
      const projectId = String(a.projectId ?? "default");
      const tenantId = process.env.APEX_AUDIT_TENANT_ID ?? "sandbox-tenant";
      const limit = Math.max(1, Math.min(Number(a.limit ?? 10), 50));
      const rawQuery = String(a.query ?? "");
      // Hierarchical scope filters
      const sessionId = a.sessionId ? String(a.sessionId) : undefined;
      const agentId = a.agentId ? String(a.agentId) : undefined;
      const userId = a.userId ? String(a.userId) : undefined;
      const memoryTier = a.memoryTier ? String(a.memoryTier) : undefined;
      const crossSession = a.crossSession === true;
      
      // Resolve temporal bounds: explicit params first, then auto-detect from query text.
      let startDate = a.start_date ? new Date(String(a.start_date)) : undefined;
      let endDate = a.end_date ? new Date(String(a.end_date)) : undefined;
      let temporalTrace = "none";
      if (!startDate && !endDate) {
        const parsed = chrono.parse(rawQuery);
        if (parsed.length > 0) {
          const ref = parsed[0];
          startDate = ref.start.date();
          endDate = ref.end ? ref.end.date() : new Date(startDate.getTime() + 86_400_000);
          temporalTrace = `auto-detected "${ref.text}" → ${startDate.toISOString()}..${endDate?.toISOString() ?? startDate.toISOString()}`;
        }
      }
      try {
        let whereClause = `WHERE f.tenant_id = $1 AND f.bank_id = $2 AND f.project_id = $3`;
        const params: any[] = [tenantId, bankId, projectId];
        let paramIdx = 4;

        if (sessionId && !crossSession) {
          whereClause += ` AND f.session_id = $${paramIdx++}`;
          params.push(sessionId);
        }
        if (agentId) {
          whereClause += ` AND f.agent_id = $${paramIdx++}`;
          params.push(agentId);
        }
        if (userId) {
          whereClause += ` AND f.user_id = $${paramIdx++}`;
          params.push(userId);
        }
        if (memoryTier) {
          whereClause += ` AND f.memory_tier = $${paramIdx++}`;
          params.push(memoryTier);
        }
        if (startDate && !isNaN(startDate.getTime())) {
          whereClause += ` AND f.created_at >= $${paramIdx++}`;
          params.push(startDate.toISOString());
        }
        if (endDate && !isNaN(endDate.getTime())) {
          whereClause += ` AND f.created_at < $${paramIdx++}`;
          params.push(endDate.toISOString());
        }
        // Soft delete filter
        whereClause += ` AND NOT EXISTS (SELECT 1 FROM deleted_facts d WHERE d.tenant_id = f.tenant_id AND d.bank_id = f.bank_id AND d.fact_id = f.id)`;

        const selectClause = `SELECT f.id, f.bank_id, f.claim, f.confidence, f.created_at, f.project_id, f.metadata, f.entity, f.category, f.importance, f.occurrences, f.session_id, f.agent_id, f.user_id, f.memory_tier, f.entity_ids`;
        const sql = `${selectClause} FROM facts f ${whereClause} ORDER BY f.importance DESC LIMIT $${paramIdx++}`;
        params.push(limit);

        const result = await pool.query(sql, params);
        const facts = result.rows.map(rowToFact);
        if (facts.length === 0) {
          const traceMsg = temporalTrace === "none" ? "no facts matched scope" : `${temporalTrace}; no facts matched`;
          return { content: [{ type: "text", text: JSON.stringify({ facts: [], trace: traceMsg, bankId, scope: { sessionId, agentId, userId, memoryTier, crossSession } }) }] };
        }
        const { facts: selected, trace } = hybridRecall(facts, rawQuery, limit);
        return { content: [{ type: "text", text: JSON.stringify({ facts: selected, trace: `${trace} · ${temporalTrace}`, bankId, scope: { sessionId, agentId, userId, memoryTier, crossSession } }) }] };
      } catch (err) {
        // Fallback to simple SQL if hybrid fails
        const fallback = await pool.query(
          `SELECT claim as text, importance, category, entity FROM facts WHERE bank_id = $1 ORDER BY created_at DESC LIMIT $2`,
          [bankId, limit]
        );
        return { content: [{ type: "text", text: JSON.stringify({ facts: fallback.rows, trace: "fallback-sql", bankId }) }] };
      }
    }
    if (name === "list_banks") {
      if (!pool) return { content: [{ type: "text", text: "[]" }] };
      const result = await pool.query(`SELECT DISTINCT bank_id FROM facts`);
      return { content: [{ type: "text", text: JSON.stringify(result.rows.map((r: any) => r.bank_id)) }] };
    }
    if (name === "create_bank") {
      return { content: [{ type: "text", text: `Bank "${a.name ?? "default"}" ready.` }] };
    }
    if (name === "reflect") {
      if (!pool) return { content: [{ type: "text", text: "PostgreSQL not configured." }] };
      const bankId = String(a.bankId ?? "default");
      const limit = Math.max(1, Math.min(Number(a.limit ?? 5), 50));
      try {
        const result = await pool.query(
          `SELECT id, bank_id, claim, confidence, created_at, project_id FROM facts WHERE bank_id = $1`,
          [bankId]
        );
        const facts = result.rows.map(rowToFact);
        const { facts: selected } = hybridRecall(facts, String(a.query ?? "reflect"), limit);
        const summary = selected.map((f) => f.text).join("; ");
        return { content: [{ type: "text", text: `Reflection over ${selected.length} facts: ${summary}` }] };
      } catch (err) {
        const fallback = await pool.query(
          `SELECT claim as text, importance, category, entity FROM facts WHERE bank_id = $1 ORDER BY created_at DESC LIMIT $2`,
          [bankId, limit]
        );
        const summary = fallback.rows.map((r: any) => r.text).join("; ");
        return { content: [{ type: "text", text: `Reflection over ${fallback.rows.length} facts: ${summary}` }] };
      }
    }
    if (name === "consolidate") {
      if (!pool) return { content: [{ type: "text", text: "PostgreSQL not configured." }] };
      const bankId = String(a.bankId ?? "default");
      try {
        const result = await pool.query(
          `SELECT id, bank_id, claim, confidence, created_at, project_id FROM facts WHERE bank_id = $1`,
          [bankId]
        );
        const facts = result.rows.map(rowToFact);
        if (facts.length === 0) {
          return { content: [{ type: "text", text: JSON.stringify({ observations_created: 0, observations_updated: 0, facts_merged: 0, bankId, observations: [], trace: "no facts" }) }] };
        }
        const consolidation = consolidateFacts(facts);
        return { content: [{ type: "text", text: JSON.stringify({ ...consolidation, bankId, trace: `grouped by entity into ${consolidation.observations.length} clusters` }) }] };
      } catch (err) {
        return { content: [{ type: "text", text: `Error: ${err instanceof Error ? err.message : String(err)}` }], isError: true };
      }
    }
    if (name === "list_observations") {
      if (!pool) return { content: [{ type: "text", text: "PostgreSQL not configured." }] };
      const bankId = String(a.bankId ?? "default");
      const topicFilter = a.topic ? String(a.topic).toLowerCase() : null;
      const minProofCount = a.minProofCount != null ? Math.max(1, Number(a.minProofCount)) : null;
      try {
        const result = await pool.query(
          `SELECT id, bank_id, claim, confidence, created_at, project_id FROM facts WHERE bank_id = $1`,
          [bankId]
        );
        const facts = result.rows.map(rowToFact);
        if (facts.length === 0) {
          return { content: [{ type: "text", text: JSON.stringify({ observations: [], total: 0, bankId, trace: "no facts" }) }] };
        }
        const consolidation = consolidateFacts(facts);
        let filtered = consolidation.observations;
        if (topicFilter) {
          filtered = filtered.filter((o) => o.topic.toLowerCase().includes(topicFilter));
        }
        if (minProofCount != null) {
          filtered = filtered.filter((o) => o.proof_count >= minProofCount);
        }
        filtered.sort((a, b) => b.proof_count - a.proof_count);
        return { content: [{ type: "text", text: JSON.stringify({ observations: filtered, total: filtered.length, bankId, trace: `read-only consolidation of ${facts.length} fact(s) into ${filtered.length} observation(s)` }) }] };
      } catch (err) {
        return { content: [{ type: "text", text: `Error: ${err instanceof Error ? err.message : String(err)}` }], isError: true };
      }
    }
    if (name === "decay") {
      if (!pool) return { content: [{ type: "text", text: "PostgreSQL not configured." }] };
      const bankId = String(a.bankId ?? "default");
      const staleDays = Math.max(1, Number(a.staleDays ?? 30));
      const now = new Date();
      try {
        const result = await pool.query(
          `SELECT id, claim, confidence, created_at FROM facts WHERE bank_id = $1`,
          [bankId]
        );
        let decayed = 0;
        let archived = 0;
        for (const row of result.rows) {
          const created = new Date(row.created_at).getTime();
          const ageDays = (now.getTime() - created) / (24 * 3600 * 1000);
          if (ageDays < staleDays) continue;
          const factor = 1 / (1 + ageDays / 30);
          const nextConf = Math.max(0, Math.min(100, Math.round(row.confidence * factor * 100)));
          if (nextConf <= 10) {
            await pool.query(`DELETE FROM facts WHERE id = $1 AND bank_id = $2`, [row.id, bankId]);
            archived++;
          } else {
            await pool.query(`UPDATE facts SET confidence = $1 WHERE id = $2 AND bank_id = $3`, [nextConf / 100, row.id, bankId]);
            decayed++;
          }
        }
        return { content: [{ type: "text", text: JSON.stringify({ decayed, archived, bankId, staleDays, trace: `age threshold ${staleDays} days` }) }] };
      } catch (err) {
        return { content: [{ type: "text", text: `Error: ${err instanceof Error ? err.message : String(err)}` }], isError: true };
      }
    }
    if (name === "context_pack") {
      const raw = typeof a.facts === "string" ? JSON.parse(a.facts as string) : (a.facts as any[]);
      const facts = (Array.isArray(raw) ? raw : []).map((f: any, i: number) => ({
        entity: String(f.entity ?? "general"),
        category: f.category ?? "workflow",
        content: String(f.content ?? f.text ?? ""),
        confidence: Number(f.confidence ?? 0.6),
        importance: Number(f.importance ?? 50),
        occurrences: Number(f.occurrences ?? 1),
      }));
      const keywords = String(a.query ?? "").toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 1);
      const scored = facts.map((f: any) => {
        const c = f.content.toLowerCase();
        let overlap = 0;
        for (const k of keywords) if (c.includes(k)) overlap++;
        return { f, score: overlap * 3 + f.importance / 25 + f.confidence };
      }).sort((x: any, y: any) => y.score - x.score).slice(0, 15);
      let used = 0;
      const packed: any[] = [];
      for (const s of scored) {
        const t = Math.max(1, Math.ceil(s.f.content.length / 4));
        if (used + t > 1500) continue;
        packed.push(s.f);
        used += t;
      }
      return { content: [{ type: "text", text: JSON.stringify({ task: a.task ?? a.query, facts: packed, tokensUsed: used }) }] };
    }
    if (name === "get_last_project") {
      if (!pool) return { content: [{ type: "text", text: "PostgreSQL not configured." }] };
      const result = await pool.query(
        `SELECT session_id, bank_id, cwd, project_name, last_activity_at, message_count FROM sessions WHERE tenant_id = 'sandbox-tenant' ORDER BY last_activity_at DESC LIMIT 1`
      );
      if (result.rows.length === 0) return { content: [{ type: "text", text: JSON.stringify({ project: null }) }] };
      const session = result.rows[0];
      const factsResult = await pool.query(
        `SELECT entity, category, claim, importance FROM facts WHERE bank_id = $1 ORDER BY importance DESC LIMIT 5`,
        [session.bank_id]
      );
      return { content: [{ type: "text", text: JSON.stringify({ project: session.project_name, cwd: session.cwd, lastActivity: session.last_activity_at, messageCount: session.message_count, topFacts: factsResult.rows }) }] };
    }
    if (name === "list_recent_projects") {
      if (!pool) return { content: [{ type: "text", text: "PostgreSQL not configured." }] };
      const result = await pool.query(
        `SELECT DISTINCT ON (cwd) cwd, project_name, last_activity_at, bank_id FROM sessions WHERE tenant_id = 'sandbox-tenant' ORDER BY cwd, last_activity_at DESC LIMIT $1`,
        [a.limit ?? 10]
      );
      return { content: [{ type: "text", text: JSON.stringify(result.rows) }] };
    }
    
    // --- NEW: Temporal Knowledge Graph Tools ---
    if (name === "search_graph") {
      if (!pool) return { content: [{ type: "text", text: "PostgreSQL not configured." }] };
      const bankId = String(a.bankId ?? "default");
      const projectId = String(a.projectId ?? "default");
      const tenantId = process.env.APEX_AUDIT_TENANT_ID ?? "sandbox-tenant";
      const query = String(a.query ?? "");
      const limit = Math.max(1, Math.min(Number(a.limit ?? 15), 50));
      const weights = a.weights as { bm25?: number; semantic?: number; graph?: number } ?? { bm25: 1.0, semantic: 1.0, graph: 0.5 };
      const wSemantic = weights.semantic ?? 1.0;
      const wBm25 = weights.bm25 ?? 1.0;
      const wGraph = weights.graph ?? 0.5;
      const tiers = (a.tiers as string[] ?? ["core", "archival"]) as ("core" | "archival" | "recall")[];
      const entityTypes = a.entity_types as string[] ?? [];
      const relationTypes = a.relation_types as string[] ?? [];
      const validAt = a.valid_at ? new Date(String(a.valid_at)) : new Date();
      // Hierarchical scope filters
      const sessionId = a.sessionId ? String(a.sessionId) : undefined;
      const agentId = a.agentId ? String(a.agentId) : undefined;
      const userId = a.userId ? String(a.userId) : undefined;
      const crossSession = a.crossSession === true;
      
      try {
        // 1. Get facts with hierarchical scope filtering
        let factsSql = `
          SELECT f.id, f.entity, f.category, f.claim, f.confidence, f.importance, f.occurrences, 
                 f.session_id, f.agent_id, f.user_id, f.memory_tier, f.entity_ids, f.created_at
          FROM facts f
          WHERE f.tenant_id = $1 AND f.bank_id = $2 AND f.project_id = $3
            AND f.memory_tier = ANY($4)
        `;
        const factsParams: any[] = [tenantId, bankId, projectId, tiers];
        let paramIdx = 5;

        if (sessionId && !crossSession) {
          factsSql += ` AND f.session_id = $${paramIdx++}`;
          factsParams.push(sessionId);
        }
        if (agentId) {
          factsSql += ` AND f.agent_id = $${paramIdx++}`;
          factsParams.push(agentId);
        }
        if (userId) {
          factsSql += ` AND f.user_id = $${paramIdx++}`;
          factsParams.push(userId);
        }
        factsSql += ` AND NOT EXISTS (SELECT 1 FROM deleted_facts d WHERE d.tenant_id = f.tenant_id AND d.bank_id = f.bank_id AND d.fact_id = f.id)`;
        
        const factsResult = await pool.query(factsSql, factsParams);
        
        // 2. Get entities (optionally filtered by type)
        let entitiesSql = `SELECT * FROM kg_entities WHERE tenant_id = $1 AND bank_id = $2 AND project_id = $3`;
        const entitiesParams = [tenantId, bankId, projectId];
        if (entityTypes.length > 0) {
          entitiesSql += ` AND type = ANY($${entitiesParams.length + 1})`;
          entitiesParams.push(entityTypes as unknown as string);
        }
        const entitiesResult = await pool.query(entitiesSql, entitiesParams);
        
        // 3. Get relationships (optionally filtered by type and temporal validity)
        let relsSql = `
          SELECT r.*, se.name as source_name, se.type as source_type, te.name as target_name, te.type as target_type
          FROM kg_relationships r
          JOIN kg_entities se ON se.id = r.source_entity_id
          JOIN kg_entities te ON te.id = r.target_entity_id
          WHERE r.tenant_id = $1 AND r.bank_id = $2 AND r.project_id = $3
            AND r.valid_at <= $4
            AND (r.invalid_at IS NULL OR r.invalid_at > $4)
        `;
        const relsParams = [tenantId, bankId, projectId, validAt.toISOString()];
        if (relationTypes.length > 0) {
          relsSql += ` AND r.relation_type = ANY($${relsParams.length + 1})`;
          relsParams.push(relationTypes as unknown as string);
        }
        const relsResult = await pool.query(relsSql, relsParams);
        
        // 4. Hybrid scoring (BM25 + semantic + graph)
        const facts = factsResult.rows.map((row: any) => ({
          id: row.id,
          entity: row.entity,
          category: row.category,
          content: row.claim,
          confidence: row.confidence,
          importance: row.importance,
          occurrences: row.occurrences,
          session_id: row.session_id,
          agent_id: row.agent_id,
          user_id: row.user_id,
          memory_tier: row.memory_tier,
          entity_ids: row.entity_ids,
          created_at: row.created_at,
          text: row.claim,
        }));
        
        const entities = entitiesResult.rows.map((row: any) => ({
          id: row.id,
          name: row.name,
          type: row.type,
          description: row.description,
          confidence: row.confidence,
          importance: row.importance,
        }));
        
        const relationships = relsResult.rows.map((row: any) => ({
          id: row.id,
          source_entity_id: row.source_entity_id,
          target_entity_id: row.target_entity_id,
          relation_type: row.relation_type,
          valid_at: row.valid_at,
          invalid_at: row.invalid_at,
          confidence: row.confidence,
          source_name: row.source_name,
          target_name: row.target_name,
        }));
        
        // Simple hybrid scoring
        const qEmb = embed(query);
        const bm25 = buildBm25(facts.map((f: any) => f.text));
        const qTokens = new Set(tokenize(query));
        
        const scored = facts.map((f: any, i: number) => {
          const sem = cosine(qEmb, embed(f.text));
          const kw = bm25(i, query);
          let graphBoost = 1;
          // Graph boost: if fact's entities are connected to query entities
          const factEntityIds = f.entity_ids ?? [];
          if (factEntityIds.length > 0) {
            const connected = relationships.filter((r: any) => 
              factEntityIds.includes(r.source_entity_id) || factEntityIds.includes(r.target_entity_id)
            ).length;
            if (connected > 0) graphBoost = 1 + connected * 0.1;
          }
          const entityOverlap = f.entity_ids?.filter((e: string) => {
            const ent = entities.find((en: any) => en.id === e);
            return ent && qTokens.has(ent.name.toLowerCase());
          }).length ?? 0;
          const entityBoost = entityOverlap > 0 ? 1 + entityOverlap * 0.2 : 1;
          const recency = 1 - Math.min(Math.max(Date.now() - new Date(f.created_at).getTime(), 0) / (365 * 24 * 3600 * 1000), 1);
          const base = sem * wSemantic + kw * wBm25 + recency * 0.2;
          return { f, score: base * entityBoost * graphBoost, sem, kw, entityBoost, graphBoost };
        });
        
        const ranked = scored.sort((a: any, b: any) => b.score - a.score);
        const selected: any[] = [];
        let used = 0;
        const maxTokens = limit * 100;
        for (const s of ranked) {
          if (selected.length >= limit) break;
          if (used + (s.f.text.length / 4) > maxTokens && selected.length > 0) continue;
          selected.push(s.f);
          used += s.f.text.length / 4;
        }
        if (selected.length === 0 && ranked.length > 0) selected.push(ranked[0].f);
        
        return { content: [{ type: "text", text: JSON.stringify({ 
          facts: selected, 
          entities: entities.slice(0, 20),
          relationships: relationships.slice(0, 20),
          trace: `hybrid: semantic(${wSemantic})+bm25(${wBm25})+graph(${wGraph}), ${facts.length} facts, ${entities.length} entities, ${relationships.length} rels, ${selected.length} selected`,
          scope: { sessionId, agentId, userId, crossSession, tiers }
        }) }] };
      } catch (err) {
        return { content: [{ type: "text", text: `Error: ${err instanceof Error ? err.message : String(err)}` }], isError: true };
      }
    }
    
    if (name === "get_entity") {
      if (!pool) return { content: [{ type: "text", text: "PostgreSQL not configured." }] };
      const entityId = String(a.entity_id);
      const bankId = String(a.bankId ?? "default");
      const tenantId = process.env.APEX_AUDIT_TENANT_ID ?? "sandbox-tenant";
      const includeRels = a.include_relationships !== false;
      const hops = Math.max(1, Math.min(Number(a.hops ?? 1), 2));
      // Hierarchical scope filters for facts
      const sessionId = a.sessionId ? String(a.sessionId) : undefined;
      const agentId = a.agentId ? String(a.agentId) : undefined;
      const userId = a.userId ? String(a.userId) : undefined;
      const memoryTier = a.memoryTier ? String(a.memoryTier) : undefined;
      
      try {
        // Get entity
        const entityResult = await pool.query(
          `SELECT * FROM kg_entities WHERE id = $1 AND tenant_id = $2`,
          [entityId, tenantId]
        );
        if (entityResult.rows.length === 0) {
          return { content: [{ type: "text", text: JSON.stringify({ entity: null, error: "Not found" }) }] };
        }
        const entity = entityResult.rows[0];
        
        // Get facts linked to this entity with hierarchical scope filtering
        let factsSql = `
          SELECT f.id, f.entity, f.category, f.claim, f.confidence, f.importance, f.occurrences, f.memory_tier, f.created_at,
                 f.session_id, f.agent_id, f.user_id, f.entity_ids
          FROM facts f
          WHERE f.tenant_id = $1 AND f.bank_id = $2 AND $3 = ANY(f.entity_ids)
        `;
        const factsParams: any[] = [tenantId, bankId, entityId];
        let paramIdx = 4;

        if (sessionId) {
          factsSql += ` AND f.session_id = $${paramIdx++}`;
          factsParams.push(sessionId);
        }
        if (agentId) {
          factsSql += ` AND f.agent_id = $${paramIdx++}`;
          factsParams.push(agentId);
        }
        if (userId) {
          factsSql += ` AND f.user_id = $${paramIdx++}`;
          factsParams.push(userId);
        }
        if (memoryTier) {
          factsSql += ` AND f.memory_tier = $${paramIdx++}`;
          factsParams.push(memoryTier);
        }
        factsSql += ` ORDER BY f.importance DESC LIMIT 20`;
        
        const factsResult = await pool.query(factsSql, factsParams);
        
        let relationships: any[] = [];
        if (includeRels) {
          // Get relationships within N hops
          const relsResult = await pool.query(
            `WITH RECURSIVE rel_hops AS (
              SELECT r.*, 1 as hop
              FROM kg_relationships r
              WHERE r.tenant_id = $1 AND (r.source_entity_id = $2 OR r.target_entity_id = $2)
              UNION ALL
              SELECT r.*, rh.hop + 1
              FROM kg_relationships r
              JOIN rel_hops rh ON (r.source_entity_id = rh.target_entity_id OR r.target_entity_id = rh.source_entity_id)
              WHERE r.tenant_id = $1 AND rh.hop < $3
            )
            SELECT DISTINCT ON (r.id) r.*, se.name as source_name, se.type as source_type, te.name as target_name, te.type as target_type
            FROM rel_hops r
            JOIN kg_entities se ON se.id = r.source_entity_id
            JOIN kg_entities te ON te.id = r.target_entity_id
            WHERE r.tenant_id = $1`,
            [tenantId, entityId, hops]
          );
          relationships = relsResult.rows;
        }
        
        return { content: [{ type: "text", text: JSON.stringify({ entity, facts: factsResult.rows, relationships, scope: { sessionId, agentId, userId, memoryTier } }) }] };
      } catch (err) {
        return { content: [{ type: "text", text: `Error: ${err instanceof Error ? err.message : String(err)}` }], isError: true };
      }
    }
    
    if (name === "get_relationships") {
      if (!pool) return { content: [{ type: "text", text: "PostgreSQL not configured." }] };
      const entityIds = (a.entity_ids as string[]) ?? [];
      const bankId = String(a.bankId ?? "default");
      const tenantId = process.env.APEX_AUDIT_TENANT_ID ?? "sandbox-tenant";
      const relationTypes = a.relation_types as string[] ?? [];
      const validAt = a.valid_at ? new Date(String(a.valid_at)) : new Date();
      
      if (entityIds.length === 0) {
        return { content: [{ type: "text", text: JSON.stringify({ relationships: [], error: "entity_ids required" }) }] };
      }
      
      try {
        let sql = `
          SELECT r.*, se.name as source_name, se.type as source_type, te.name as target_name, te.type as target_type
          FROM kg_relationships r
          JOIN kg_entities se ON se.id = r.source_entity_id
          JOIN kg_entities te ON te.id = r.target_entity_id
          WHERE r.tenant_id = $1
            AND (r.source_entity_id = ANY($2) OR r.target_entity_id = ANY($2))
            AND r.valid_at <= $3
            AND (r.invalid_at IS NULL OR r.invalid_at > $3)
        `;
        const params = [tenantId, entityIds, validAt.toISOString()];
        if (relationTypes.length > 0) {
          sql += ` AND r.relation_type = ANY($${params.length + 1})`;
          params.push(relationTypes);
        }
        sql += ` ORDER BY r.valid_at DESC LIMIT 50`;
        
        const result = await pool.query(sql, params);
        return { content: [{ type: "text", text: JSON.stringify({ relationships: result.rows }) }] };
      } catch (err) {
        return { content: [{ type: "text", text: `Error: ${err instanceof Error ? err.message : String(err)}` }], isError: true };
      }
    }
    
    if (name === "save_checkpoint") {
      if (!pool) return { content: [{ type: "text", text: "PostgreSQL not configured." }] };
      const sessionId = String(a.session_id);
      const turnNumber = Math.max(1, Number(a.turn_number));
      const state = a.state;
      const bankId = String(a.bankId ?? "default");
      const projectId = String(a.projectId ?? "default");
      const tenantId = process.env.APEX_AUDIT_TENANT_ID ?? "sandbox-tenant";
      
      try {
        await pool.query(
          `INSERT INTO checkpoints (tenant_id, bank_id, project_id, session_id, turn_number, state_json)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (tenant_id, bank_id, project_id, session_id, turn_number)
           DO UPDATE SET state_json = EXCLUDED.state_json`,
          [tenantId, bankId, projectId, sessionId, turnNumber, JSON.stringify(state)]
        );
        return { content: [{ type: "text", text: JSON.stringify({ ok: true, sessionId, turnNumber }) }] };
      } catch (err) {
        return { content: [{ type: "text", text: `Error: ${err instanceof Error ? err.message : String(err)}` }], isError: true };
      }
    }
    
    if (name === "load_checkpoint") {
      if (!pool) return { content: [{ type: "text", text: "PostgreSQL not configured." }] };
      const sessionId = String(a.session_id);
      const turnNumber = Math.max(1, Number(a.turn_number));
      const bankId = String(a.bankId ?? "default");
      const projectId = String(a.projectId ?? "default");
      const tenantId = process.env.APEX_AUDIT_TENANT_ID ?? "sandbox-tenant";
      
      try {
        const result = await pool.query(
          `SELECT state_json FROM checkpoints
           WHERE tenant_id = $1 AND bank_id = $2 AND project_id = $3 AND session_id = $4 AND turn_number = $5`,
          [tenantId, bankId, projectId, sessionId, turnNumber]
        );
        return { content: [{ type: "text", text: JSON.stringify({ state: result.rows[0]?.state_json ?? null, sessionId, turnNumber }) }] };
      } catch (err) {
        return { content: [{ type: "text", text: `Error: ${err instanceof Error ? err.message : String(err)}` }], isError: true };
      }
    }
    
    if (name === "cross_session_recall") {
      if (!pool) return { content: [{ type: "text", text: "PostgreSQL not configured." }] };
      const bankId = String(a.bankId ?? "default");
      const userId = String(a.userId);
      const projectId = a.projectId ? String(a.projectId) : undefined;
      const agentId = a.agentId ? String(a.agentId) : undefined;
      const memoryTier = a.memoryTier ? String(a.memoryTier) : undefined;
      const tenantId = process.env.APEX_AUDIT_TENANT_ID ?? "sandbox-tenant";
      const limit = Math.max(1, Math.min(Number(a.limit ?? 15), 50));
      const query = String(a.query ?? "");
      
      if (!userId) {
        return { content: [{ type: "text", text: JSON.stringify({ facts: [], error: "userId is required" }) }] };
      }
      
      try {
        let whereClause = `WHERE f.tenant_id = $1 AND f.bank_id = $2 AND f.user_id = $3`;
        const params: any[] = [tenantId, bankId, userId];
        let paramIdx = 4;

        if (projectId) {
          whereClause += ` AND f.project_id = $${paramIdx++}`;
          params.push(projectId);
        }
        if (agentId) {
          whereClause += ` AND f.agent_id = $${paramIdx++}`;
          params.push(agentId);
        }
        if (memoryTier) {
          whereClause += ` AND f.memory_tier = $${paramIdx++}`;
          params.push(memoryTier);
        }
        // Note: NO session_id filter - this IS cross-session aggregation

        whereClause += ` AND NOT EXISTS (SELECT 1 FROM deleted_facts d WHERE d.tenant_id = f.tenant_id AND d.bank_id = f.bank_id AND d.fact_id = f.id)`;

        const selectClause = `SELECT f.id, f.bank_id, f.claim, f.confidence, f.created_at, f.project_id, f.metadata, f.entity, f.category, f.importance, f.occurrences, f.session_id, f.agent_id, f.user_id, f.memory_tier, f.entity_ids`;
        const sql = `${selectClause} FROM facts f ${whereClause} ORDER BY f.importance DESC LIMIT $${paramIdx++}`;
        params.push(limit);

        const result = await pool.query(sql, params);
        const facts = result.rows.map(rowToFact);
        
        if (facts.length === 0) {
          return { content: [{ type: "text", text: JSON.stringify({ facts: [], trace: "no facts matched cross-session query", bankId, userId }) }] };
        }
        
        const { facts: selected, trace } = hybridRecall(facts, query, limit);
        return { content: [{ type: "text", text: JSON.stringify({ facts: selected, trace: `${trace} · cross-session`, bankId, userId, scope: { projectId, agentId, memoryTier, crossSession: true } }) }] };
      } catch (err) {
        return { content: [{ type: "text", text: `Error: ${err instanceof Error ? err.message : String(err)}` }], isError: true };
      }
    }
    
    return { content: [{ type: "text", text: `Unknown tool: ${name}` }] };
  } catch (err) {
    return { content: [{ type: "text", text: `Error: ${err instanceof Error ? err.message : String(err)}` }], isError: true };
  }
});
  return s;
}

const TRANSPORT = process.env.MCP_TRANSPORT ?? "stdio";
const HTTP_PORT = parseInt(process.env.MCP_HTTP_PORT ?? "4319", 10);

// Map OpenCode x-dev-* HTTP headers to MCP initialize params fields.
// OpenCode sends agent/tenant/bank/project identity as headers; the hindsight-memory
// server validates them as JSON-RPC initialize params body fields, so we inject them.
function devHeadersToParams(headers: IncomingHttpHeaders): Record<string, unknown> {
  const params: Record<string, unknown> = {};
  const subject = headers["x-dev-subject"];
  const tenantId = headers["x-dev-tenant-id"];
  const bankId = headers["x-dev-bank-id"];
  const projectId = headers["x-dev-allowed-project-ids"];
  if (subject) params.agentId = String(subject);
  if (tenantId) params.tenantId = String(tenantId);
  if (bankId) params.bankId = String(bankId);
  if (projectId) params.projectId = String(projectId);
  params.provider = "opencode";
  return params;
}

if (TRANSPORT === "http") {
  const httpServer = createServer(async (req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "http://localhost:3000");
    res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, x-dev-subject, x-dev-tenant-id, x-dev-scopes, x-dev-bank-id, x-dev-allowed-project-ids");

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.method !== "POST" || (req.url !== "/mcp" && req.url !== "/api/mcp")) {
      res.writeHead(404);
      res.end();
      return;
    }

    // Stateless: a fresh Server+transport per request. The MCP SDK Server can only
    // bind to one transport (connect() twice throws), so we create both per request.
    const transport = new StreamableHTTPServerTransport({});
    const requestServer = createMcpServer();
    await requestServer.connect(transport);

    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", async () => {
      try {
        const parsed = JSON.parse(body);
        // Inject x-dev-* headers into initialize params so the server can validate identity.
        if (parsed.method === "initialize" && parsed.params && typeof parsed.params === "object") {
          parsed.params = { ...parsed.params, ...devHeadersToParams(req.headers) };
        }
        await transport.handleRequest(req, res, parsed);
      } catch (err: any) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: err.message }));
      }
    });
  });

  httpServer.listen(HTTP_PORT, () => {
    console.log(`[MCP] StreamableHTTP ready → http://localhost:${HTTP_PORT}/mcp`);
  });
} else {
  const stdio = new StdioServerTransport();
  await createMcpServer().connect(stdio);
  console.log("[MCP] stdio transport ready");
}
