import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { ListToolsRequestSchema, CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { Pool } from "pg";
import { createServer } from "http";
import * as chrono from "chrono-node";
const pool = process.env.APEX_DATABASE_URL ? new Pool({ connectionString: process.env.APEX_DATABASE_URL }) : null;
/* ---------------- deterministic NLP (mirrors lib/engine/nlp.ts) ---------------- */
const STOPWORDS = new Set("the a an and or but if then than that this these those of to in on for with without from at by is are was were be been being i you he she it we they me him her us them my your his its our their do does did done have has had having will would can could should may might must not no yes so as about into over after before during between".split(" "));
export function tokenize(text) {
    return text
        .toLowerCase()
        .replace(/[^a-z0-9\s'-]/g, " ")
        .split(/\s+/)
        .filter((t) => t.length > 1 && !STOPWORDS.has(t));
}
export function hash32(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
        h ^= str.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return h >>> 0;
}
export function embed(text) {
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
    for (let i = 0; i < 128; i++)
        norm += v[i] * v[i];
    norm = Math.sqrt(norm) || 1;
    for (let i = 0; i < 128; i++)
        v[i] /= norm;
    return v;
}
/* ---------------- PII / secret redaction ---------------- */
const SECRET_KEY = /(token|secret|password|api[-_]?key|authorization|credential)/i;
/** redact values of keys that look like secrets: "api_key=sk-123" -> "api_key=[REDACTED_SECRET]" */
export function redactContentString(text) {
    return text.replace(/((?:^|[\s;,])([A-Za-z_][A-Za-z0-9_]*)\s*[:=]\s*)([^\s;,]+)/gi, (_match, prefix, key, value) => {
        if (SECRET_KEY.test(key))
            return `${prefix}[REDACTED_SECRET]`;
        return prefix + value;
    });
}
/* ---------------- network classification ---------------- */
const OPINION_CUES = /\b(i think|i believe|in my view|i feel|prefers?|prefer|love[sd]?|hate[sd]?|best|better|worse|should|opinion|favorite|favourite)\b/i;
const EXPERIENCE_CUES = /\b(^|\.\s*)(i |we )(recommended|suggested|helped|told|advised|built|created|ran|used|tried|decided|chose|picked|answered|asked|showed|sent|wrote)\b/i;
function classifyNetwork(text, speaker) {
    if (speaker === "assistant" || EXPERIENCE_CUES.test(text))
        return "experience";
    if (OPINION_CUES.test(text))
        return "opinion";
    return "world";
}
function initialConfidence(text) {
    let c = 0.55;
    if (/\b(strongly|definitely|absolutely|always)\b/i.test(text))
        c += 0.2;
    if (/\b(maybe|perhaps|probably|might|sometimes)\b/i.test(text))
        c -= 0.15;
    if (/\bbecause\b/i.test(text))
        c += 0.1;
    return Math.min(0.95, Math.max(0.2, c));
}
export function cosine(a, b) {
    let dot = 0;
    for (let i = 0; i < a.length; i++)
        dot += a[i] * b[i];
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
export function extractEntities(text) {
    const found = new Set();
    const caps = text.match(/\b([A-Z][a-zA-Z0-9]*(?:\s+[A-Z][a-zA-Z0-9]*)*)\b/g) ?? [];
    for (const c of caps) {
        const first = c.split(" ")[0];
        if (ENTITY_BLACKLIST.has(first)) {
            const rest = c.split(" ").slice(1).join(" ");
            if (rest)
                found.add(rest);
            continue;
        }
        found.add(c);
    }
    const quoted = text.match(/"([^"]{2,40})"/g) ?? [];
    for (const qstr of quoted)
        found.add(qstr.replace(/"/g, ""));
    const tech = text.match(/\b(python|javascript|typescript|react|vue|rust|golang|postgres|postgresql|redis|valkey|docker|kubernetes|tensorflow|pytorch|pandas|nextjs|tailwind)\b/gi) ?? [];
    for (const t of tech)
        found.add(t.charAt(0).toUpperCase() + t.slice(1).toLowerCase());
    return [...found].slice(0, 8);
}
export function buildBm25(docs) {
    const tokenized = docs.map(tokenize);
    const df = new Map();
    let total = 0;
    for (const d of tokenized) {
        total += d.length;
        for (const t of new Set(d))
            df.set(t, (df.get(t) ?? 0) + 1);
    }
    const avgdl = total / Math.max(1, tokenized.length);
    const N = tokenized.length;
    return (docIdx, query) => {
        const doc = tokenized[docIdx];
        if (!doc || doc.length === 0)
            return 0;
        const tf = new Map();
        for (const t of doc)
            tf.set(t, (tf.get(t) ?? 0) + 1);
        const q = tokenize(query);
        let score = 0;
        const k1 = 1.4, b = 0.75;
        for (const term of new Set(q)) {
            const f = tf.get(term) ?? 0;
            if (f === 0)
                continue;
            const dfTerm = df.get(term) ?? 1;
            const idf = Math.log(1 + (N - dfTerm + 0.5) / (dfTerm + 0.5));
            score += (idf * f * (k1 + 1)) / (f + k1 * (1 - b + b * (doc.length / avgdl)));
        }
        return score;
    };
}
function rowToFact(row) {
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
        metadata: row.metadata ?? {},
    };
}
function parseTemporalWindow(query, now = new Date()) {
    const q = query.toLowerCase();
    const startOf = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
    if (/\b(today)\b/.test(q))
        return { start: startOf(now), end: new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59) };
    if (/\b(yesterday)\b/.test(q)) {
        const s = new Date(now);
        s.setDate(s.getDate() - 1);
        return { start: startOf(s), end: new Date(s.getFullYear(), s.getMonth(), s.getDate(), 23, 59) };
    }
    if (/\b(last|past)\s+week\b/.test(q)) {
        const e = new Date(now);
        e.setDate(e.getDate() - 1);
        const s = new Date(e);
        s.setDate(s.getDate() - 7);
        return { start: startOf(s), end: e };
    }
    if (/\b(last|past)\s+(30\s*days|month)\b/.test(q)) {
        const e = new Date(now);
        const s = new Date(e);
        s.setDate(s.getDate() - 30);
        return { start: startOf(s), end: e };
    }
    const yearOnly = q.match(/\bin\s+(20\d{2})\b/);
    if (yearOnly) {
        const y = parseInt(yearOnly[1]);
        return { start: new Date(y, 0, 1), end: new Date(y, 11, 31, 23, 59) };
    }
    if (/\b(last|past)\s+(\d+)\s*(days?|weeks?|months?)\b/.test(q)) {
        const m = q.match(/\b(last|past)\s+(\d+)\s*(days?|weeks?|months?)\b/);
        const n = parseInt(m[2]);
        const e = new Date(now);
        const s = new Date(now);
        if (m[3].startsWith("day"))
            s.setDate(s.getDate() - n);
        else if (m[3].startsWith("week"))
            s.setDate(s.getDate() - n * 7);
        else
            s.setMonth(s.getMonth() - n);
        return { start: startOf(s), end: e };
    }
    return null;
}
/* ---------------- hybrid recall ---------------- */
function hybridRecall(facts, query, limit) {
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
            if (fs >= temporalWindow.start.getTime() && fs <= temporalWindow.end.getTime())
                tempBoost = 1.5;
        }
        const entityOverlap = f.entities.filter((e) => qTokens.has(e.toLowerCase())).length;
        const entityBoost = entityOverlap > 0 ? 1 + entityOverlap * 0.2 : 1;
        const recency = 1 - Math.min(Math.max(now.getTime() - new Date(f.mentionedAt).getTime(), 0) / (365 * 24 * 3600 * 1000), 1);
        const base = sem * 0.4 + kw * 0.4 + recency * 0.2;
        return { f, score: base * tempBoost * entityBoost, sem, kw, tempBoost, entityBoost };
    });
    // RRF-style fusion: rank by score, take top-N
    const ranked = scored.sort((a, b) => b.score - a.score);
    const selected = [];
    let used = 0;
    const maxTokens = limit * 100; // rough token budget
    for (const s of ranked) {
        if (selected.length >= limit)
            break;
        if (used + s.f.tokens > maxTokens && selected.length > 0)
            continue;
        selected.push(s.f);
        used += s.f.tokens;
    }
    if (selected.length === 0 && ranked.length > 0)
        selected.push(ranked[0].f);
    const trace = `hybrid: semantic+bm25+temporal+entity, ${facts.length} candidates, ${selected.length} selected`;
    return { facts: selected, trace };
}
/**
 * Pure consolidation: groups facts by primary entity and merges them into
 * evidence-grounded observations. Rule: refined, not overwritten.
 * No database side effects — testable without PostgreSQL.
 */
export function consolidateFacts(facts) {
    const byEntity = new Map();
    for (const f of facts) {
        const ents = extractEntities(f.text);
        const key = ents.length > 0 ? ents[0].toLowerCase() : "general";
        if (!byEntity.has(key))
            byEntity.set(key, []);
        byEntity.get(key).push(f);
    }
    const now = new Date().toISOString();
    let observationsCreated = 0;
    let observationsUpdated = 0;
    let factsMerged = 0;
    const observations = [];
    for (const [topic, groupFacts] of byEntity) {
        const sorted = [...groupFacts].sort((a, b) => b.confidence - a.confidence);
        const evidence = groupFacts.map((f) => ({
            fact_id: f.id,
            quote: f.text.slice(0, 140),
            timestamp: f.mentionedAt,
        }));
        const primary = sorted[0];
        // Refined, not overwritten: primary fact leads the summary, remaining facts are appended as supporting evidence.
        const summary = groupFacts.length === 1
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
function createMcpServer() {
    const s = new Server({ name: "hindsight-memory", version: "1.0.0" }, { capabilities: { tools: {} } });
    s.setRequestHandler(ListToolsRequestSchema, async () => ({
        tools: [
            { name: "retain", description: "Store a memory fact", inputSchema: { type: "object", properties: { content: { type: "string" }, bankId: { type: "string" }, userId: { type: "string" }, file_path: { type: "string", description: "Optional file path for structural code parsing" } }, required: ["content"] } },
            { name: "recall", description: "Search memories using 4-arm retrieval. Supports natural language time queries (e.g., \"last week\", \"in 2023\").", inputSchema: { type: "object", properties: { query: { type: "string" }, bankId: { type: "string" }, userId: { type: "string" }, limit: { type: "number" }, start_date: { type: "string", description: "Inclusive start date (ISO 8601) for temporal filtering" }, end_date: { type: "string", description: "Exclusive end date (ISO 8601) for temporal filtering" } }, required: ["query"] } },
            { name: "list_banks", description: "List all memory banks", inputSchema: { type: "object", properties: {} } },
            { name: "create_bank", description: "Create a new memory bank", inputSchema: { type: "object", properties: { name: { type: "string" }, background: { type: "string" } }, required: ["name"] } },
            { name: "reflect", description: "Reflect on stored memories", inputSchema: { type: "object", properties: { bankId: { type: "string" }, limit: { type: "number" } } } },
            { name: "context_pack", description: "Build 1500-token distilled context pack from facts", inputSchema: { type: "object", properties: { task: { type: "string" }, query: { type: "string" }, facts: { type: "string" } }, required: ["query", "facts"] } },
            { name: "consolidate", description: "Merge related facts into evidence-grounded observations with proof counts and refinement history (refined, not overwritten).", inputSchema: { type: "object", properties: { bankId: { type: "string" }, dedupThreshold: { type: "number" } }, required: ["bankId"] } },
            { name: "list_observations", description: "Read-only: Retrieve consolidated observations for a bank, including proof counts, evidence quotes, and refinement history.", inputSchema: { type: "object", properties: { bankId: { type: "string" }, topic: { type: "string" }, minProofCount: { type: "number" } }, required: ["bankId"] } },
            { name: "decay", description: "Apply age-based confidence decay to old facts in a bank", inputSchema: { type: "object", properties: { bankId: { type: "string" }, staleDays: { type: "number" } }, required: ["bankId"] } },
            { name: "get_last_project", description: "Get the most recently active project with session details", inputSchema: { type: "object", properties: {} } },
            { name: "list_recent_projects", description: "List recently active projects ordered by last activity", inputSchema: { type: "object", properties: { limit: { type: "number" } } } },
        ],
    }));
    s.setRequestHandler(CallToolRequestSchema, async (request) => {
        const { name, arguments: args } = request.params;
        const a = (args ?? {});
        try {
            if (name === "retain") {
                if (!pool)
                    return { content: [{ type: "text", text: "PostgreSQL not configured. Set APEX_DATABASE_URL." }] };
                const factId = `fact-${Date.now()}`;
                const tenantId = process.env.APEX_AUDIT_TENANT_ID ?? "sandbox-tenant";
                const now = new Date().toISOString();
                const speaker = (a.speaker ?? "user");
                const rawContent = String(a.content ?? "");
                // 1) PII / secret redaction before storage
                const redacted = redactContentString(rawContent);
                // 2) network classification → confidence
                const network = classifyNetwork(redacted, speaker);
                const confidence = network === "opinion" ? initialConfidence(redacted) : 0.6;
                // 3) entity extraction (computed for future schema; not persisted until columns exist)
                const _entities = extractEntities(redacted);
                // 4) structural code parsing (optional, fail-safe)
                let structuralNodes = [];
                const filePath = String(a.file_path ?? "");
                if (filePath.endsWith(".ts") || filePath.endsWith(".js")) {
                    try {
                        const { parseCodeStructure } = await import("./ast-parser.js");
                        const language = filePath.endsWith(".ts") ? "typescript" : "javascript";
                        structuralNodes = parseCodeStructure(redacted, language);
                    }
                    catch {
                        // tree-sitter not available — structural nodes stay empty
                    }
                }
                const metadataPayload = JSON.stringify({ structural_nodes: structuralNodes });
                await pool.query(`INSERT INTO facts (id, tenant_id, bank_id, revision, claim, confidence, created_at, project_id, metadata) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`, [factId, tenantId, a.bankId ?? "default", 1, redacted, confidence, now, null, metadataPayload]);
                return { content: [{ type: "text", text: `Retained: ${factId} (network=${network}, confidence=${confidence.toFixed(2)}, entities=${_entities.join(",") || "none"}, structural_nodes=${structuralNodes.length})` }] };
            }
            if (name === "recall") {
                if (!pool)
                    return { content: [{ type: "text", text: "PostgreSQL not configured." }] };
                const bankId = String(a.bankId ?? "default");
                const limit = Math.max(1, Math.min(Number(a.limit ?? 10), 50));
                const rawQuery = String(a.query ?? "");
                // Resolve temporal bounds: explicit params first, then auto-detect from query text.
                let startDate = a.start_date ? new Date(String(a.start_date)) : undefined;
                let endDate = a.end_date ? new Date(String(a.end_date)) : undefined;
                let temporalTrace = "none";
                if (!startDate && !endDate) {
                    const parsed = chrono.parse(rawQuery);
                    if (parsed.length > 0) {
                        const ref = parsed[0];
                        startDate = ref.start.date();
                        // chrono-node often leaves ref.end undefined for relative references
                        // (e.g., "October", "yesterday", "last week"). Falling back to startDate
                        // creates a zero-width window that never matches. Use start + 24h instead.
                        endDate = ref.end ? ref.end.date() : new Date(startDate.getTime() + 86_400_000);
                        temporalTrace = `auto-detected "${ref.text}" → ${startDate.toISOString()}..${endDate?.toISOString() ?? startDate.toISOString()}`;
                    }
                }
                try {
                    let sql = `SELECT id, bank_id, claim, confidence, created_at, project_id, metadata FROM facts WHERE bank_id = $1`;
                    const params = [bankId];
                    let paramIdx = 2;
                    if (startDate && !isNaN(startDate.getTime())) {
                        sql += ` AND created_at >= $${paramIdx++}`;
                        params.push(startDate.toISOString());
                    }
                    if (endDate && !isNaN(endDate.getTime())) {
                        sql += ` AND created_at < $${paramIdx++}`;
                        params.push(endDate.toISOString());
                    }
                    sql += ` ORDER BY created_at DESC LIMIT $${paramIdx++}`;
                    params.push(limit);
                    const result = await pool.query(sql, params);
                    const facts = result.rows.map(rowToFact);
                    if (facts.length === 0) {
                        const traceMsg = temporalTrace === "none" ? "no facts in bank" : `${temporalTrace}; no facts matched`;
                        return { content: [{ type: "text", text: JSON.stringify({ facts: [], trace: traceMsg, bankId }) }] };
                    }
                    const { facts: selected, trace } = hybridRecall(facts, rawQuery, limit);
                    return { content: [{ type: "text", text: JSON.stringify({ facts: selected, trace: `${trace} · ${temporalTrace}`, bankId }) }] };
                }
                catch (err) {
                    // Fallback to simple SQL if hybrid fails
                    const fallback = await pool.query(`SELECT claim as text, importance, category, entity FROM facts WHERE bank_id = $1 ORDER BY created_at DESC LIMIT $2`, [bankId, limit]);
                    return { content: [{ type: "text", text: JSON.stringify({ facts: fallback.rows, trace: "fallback-sql", bankId }) }] };
                }
            }
            if (name === "list_banks") {
                if (!pool)
                    return { content: [{ type: "text", text: "[]" }] };
                const result = await pool.query(`SELECT DISTINCT bank_id FROM facts`);
                return { content: [{ type: "text", text: JSON.stringify(result.rows.map((r) => r.bank_id)) }] };
            }
            if (name === "create_bank") {
                return { content: [{ type: "text", text: `Bank "${a.name ?? "default"}" ready.` }] };
            }
            if (name === "reflect") {
                if (!pool)
                    return { content: [{ type: "text", text: "PostgreSQL not configured." }] };
                const bankId = String(a.bankId ?? "default");
                const limit = Math.max(1, Math.min(Number(a.limit ?? 5), 50));
                try {
                    const result = await pool.query(`SELECT id, bank_id, claim, confidence, created_at, project_id FROM facts WHERE bank_id = $1`, [bankId]);
                    const facts = result.rows.map(rowToFact);
                    const { facts: selected } = hybridRecall(facts, String(a.query ?? "reflect"), limit);
                    const summary = selected.map((f) => f.text).join("; ");
                    return { content: [{ type: "text", text: `Reflection over ${selected.length} facts: ${summary}` }] };
                }
                catch (err) {
                    const fallback = await pool.query(`SELECT claim as text, importance, category, entity FROM facts WHERE bank_id = $1 ORDER BY created_at DESC LIMIT $2`, [bankId, limit]);
                    const summary = fallback.rows.map((r) => r.text).join("; ");
                    return { content: [{ type: "text", text: `Reflection over ${fallback.rows.length} facts: ${summary}` }] };
                }
            }
            if (name === "consolidate") {
                if (!pool)
                    return { content: [{ type: "text", text: "PostgreSQL not configured." }] };
                const bankId = String(a.bankId ?? "default");
                try {
                    const result = await pool.query(`SELECT id, bank_id, claim, confidence, created_at, project_id FROM facts WHERE bank_id = $1`, [bankId]);
                    const facts = result.rows.map(rowToFact);
                    if (facts.length === 0) {
                        return { content: [{ type: "text", text: JSON.stringify({ observations_created: 0, observations_updated: 0, facts_merged: 0, bankId, observations: [], trace: "no facts" }) }] };
                    }
                    const consolidation = consolidateFacts(facts);
                    return { content: [{ type: "text", text: JSON.stringify({ ...consolidation, bankId, trace: `grouped by entity into ${consolidation.observations.length} clusters` }) }] };
                }
                catch (err) {
                    return { content: [{ type: "text", text: `Error: ${err instanceof Error ? err.message : String(err)}` }], isError: true };
                }
            }
            if (name === "list_observations") {
                if (!pool)
                    return { content: [{ type: "text", text: "PostgreSQL not configured." }] };
                const bankId = String(a.bankId ?? "default");
                const topicFilter = a.topic ? String(a.topic).toLowerCase() : null;
                const minProofCount = a.minProofCount != null ? Math.max(1, Number(a.minProofCount)) : null;
                try {
                    const result = await pool.query(`SELECT id, bank_id, claim, confidence, created_at, project_id FROM facts WHERE bank_id = $1`, [bankId]);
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
                }
                catch (err) {
                    return { content: [{ type: "text", text: `Error: ${err instanceof Error ? err.message : String(err)}` }], isError: true };
                }
            }
            if (name === "decay") {
                if (!pool)
                    return { content: [{ type: "text", text: "PostgreSQL not configured." }] };
                const bankId = String(a.bankId ?? "default");
                const staleDays = Math.max(1, Number(a.staleDays ?? 30));
                const now = new Date();
                try {
                    const result = await pool.query(`SELECT id, claim, confidence, created_at FROM facts WHERE bank_id = $1`, [bankId]);
                    let decayed = 0;
                    let archived = 0;
                    for (const row of result.rows) {
                        const created = new Date(row.created_at).getTime();
                        const ageDays = (now.getTime() - created) / (24 * 3600 * 1000);
                        if (ageDays < staleDays)
                            continue;
                        const factor = 1 / (1 + ageDays / 30);
                        const nextConf = Math.max(0, Math.min(100, Math.round(row.confidence * factor * 100)));
                        if (nextConf <= 10) {
                            await pool.query(`DELETE FROM facts WHERE id = $1 AND bank_id = $2`, [row.id, bankId]);
                            archived++;
                        }
                        else {
                            await pool.query(`UPDATE facts SET confidence = $1 WHERE id = $2 AND bank_id = $3`, [nextConf / 100, row.id, bankId]);
                            decayed++;
                        }
                    }
                    return { content: [{ type: "text", text: JSON.stringify({ decayed, archived, bankId, staleDays, trace: `age threshold ${staleDays} days` }) }] };
                }
                catch (err) {
                    return { content: [{ type: "text", text: `Error: ${err instanceof Error ? err.message : String(err)}` }], isError: true };
                }
            }
            if (name === "context_pack") {
                const raw = typeof a.facts === "string" ? JSON.parse(a.facts) : a.facts;
                const facts = (Array.isArray(raw) ? raw : []).map((f, i) => ({
                    entity: String(f.entity ?? "general"),
                    category: f.category ?? "workflow",
                    content: String(f.content ?? f.text ?? ""),
                    confidence: Number(f.confidence ?? 0.6),
                    importance: Number(f.importance ?? 50),
                    occurrences: Number(f.occurrences ?? 1),
                }));
                const keywords = String(a.query ?? "").toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 1);
                const scored = facts.map((f) => {
                    const c = f.content.toLowerCase();
                    let overlap = 0;
                    for (const k of keywords)
                        if (c.includes(k))
                            overlap++;
                    return { f, score: overlap * 3 + f.importance / 25 + f.confidence };
                }).sort((x, y) => y.score - x.score).slice(0, 15);
                let used = 0;
                const packed = [];
                for (const s of scored) {
                    const t = Math.max(1, Math.ceil(s.f.content.length / 4));
                    if (used + t > 1500)
                        continue;
                    packed.push(s.f);
                    used += t;
                }
                return { content: [{ type: "text", text: JSON.stringify({ task: a.task ?? a.query, facts: packed, tokensUsed: used }) }] };
            }
            if (name === "get_last_project") {
                if (!pool)
                    return { content: [{ type: "text", text: "PostgreSQL not configured." }] };
                const result = await pool.query(`SELECT session_id, bank_id, cwd, project_name, last_activity_at, message_count FROM sessions WHERE tenant_id = 'sandbox-tenant' ORDER BY last_activity_at DESC LIMIT 1`);
                if (result.rows.length === 0)
                    return { content: [{ type: "text", text: JSON.stringify({ project: null }) }] };
                const session = result.rows[0];
                const factsResult = await pool.query(`SELECT entity, category, claim, importance FROM facts WHERE bank_id = $1 ORDER BY importance DESC LIMIT 5`, [session.bank_id]);
                return { content: [{ type: "text", text: JSON.stringify({ project: session.project_name, cwd: session.cwd, lastActivity: session.last_activity_at, messageCount: session.message_count, topFacts: factsResult.rows }) }] };
            }
            if (name === "list_recent_projects") {
                if (!pool)
                    return { content: [{ type: "text", text: "PostgreSQL not configured." }] };
                const result = await pool.query(`SELECT DISTINCT ON (cwd) cwd, project_name, last_activity_at, bank_id FROM sessions WHERE tenant_id = 'sandbox-tenant' ORDER BY cwd, last_activity_at DESC LIMIT $1`, [a.limit ?? 10]);
                return { content: [{ type: "text", text: JSON.stringify(result.rows) }] };
            }
            return { content: [{ type: "text", text: `Unknown tool: ${name}` }] };
        }
        catch (err) {
            return { content: [{ type: "text", text: `Error: ${err instanceof Error ? err.message : String(err)}` }], isError: true };
        }
    });
    return s;
}
const TRANSPORT = process.env.MCP_TRANSPORT ?? "stdio";
const HTTP_PORT = parseInt(process.env.MCP_HTTP_PORT ?? "4319", 10);
if (TRANSPORT === "http") {
    const httpServer = createServer(async (req, res) => {
        res.setHeader("Access-Control-Allow-Origin", "http://localhost:3000");
        res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
        res.setHeader("Access-Control-Allow-Headers", "Content-Type");
        if (req.method === "OPTIONS") {
            res.writeHead(204);
            res.end();
            return;
        }
        if (req.method !== "POST" || req.url !== "/mcp") {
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
                await transport.handleRequest(req, res, JSON.parse(body));
            }
            catch (err) {
                res.writeHead(500, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ error: err.message }));
            }
        });
    });
    httpServer.listen(HTTP_PORT, () => {
        console.log(`[MCP] StreamableHTTP ready → http://localhost:${HTTP_PORT}/mcp`);
    });
}
else {
    const stdio = new StdioServerTransport();
    await createMcpServer().connect(stdio);
    console.log("[MCP] stdio transport ready");
}
