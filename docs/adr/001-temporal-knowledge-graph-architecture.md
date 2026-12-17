# ADR-001: Temporal Knowledge Graph Architecture for hindsight-memory-slice

**Status**: Accepted
**Date**: 2026-12-17
**Deciders**: Ray Sandbox Team
**Technical Story**: Elevate core memory from flat facts to temporal knowledge graph with hierarchical scopes, sleep-time compute, and observability

---

## Context

The current `hindsight-memory-slice` system stores memories as flat `facts` in PostgreSQL with basic metadata (tenant, bank, project, confidence, importance, occurrences). While functional for auto-capture/recall via the OpenCode plugin, it lacks:

1. **Temporal reasoning** — No `valid_at`/`invalid_at` to track when facts became true/false
2. **Entity relationships** — Facts are isolated; no graph structure for multi-hop queries
3. **Hierarchical scopes** — Single project scope; no session/agent/user scoping for cross-session memory
4. **Memory tiers** — All facts equal; no core/archival/recall distinction for context management
5. **Contradiction detection** — Conflicting facts accumulate silently
6. **Observability** — No metrics on capture/recall quality, latency, or fact utility
7. **Checkpointing** — No deterministic replay or audit trail

Competitive analysis (mem0, Zep/Graphiti, Letta, LangGraph, LangSmith, Phoenix) shows these are table-stakes for production agent memory systems.

---

## Decision

Adopt a **Temporal Knowledge Graph (TKG)** architecture with **bi-temporal modeling** (event time + ingestion time), **hierarchical memory scopes**, **three-tier memory management**, and **sleep-time compute** for continuous improvement.

### 1. Data Model Extensions

#### New Tables

```sql
-- Entities: typed nodes in the knowledge graph
CREATE TABLE entities (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       TEXT NOT NULL,
  bank_id         TEXT NOT NULL,
  project_id      TEXT NOT NULL,
  name            TEXT NOT NULL,
  type            TEXT NOT NULL,           -- Person, Project, Concept, Bug, Feature, File, Tool, Decision, Error, Preference
  description     TEXT,
  metadata        JSONB DEFAULT '{}',
  confidence      REAL DEFAULT 0.5,        -- Aggregated from supporting facts
  importance      REAL DEFAULT 0.5,        -- Centrality + recency + utility
  occurrence_count INTEGER DEFAULT 1,
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  updated_at      TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (tenant_id, bank_id, project_id, name, type)
);

-- Relationships: typed edges with bi-temporal validity
CREATE TABLE relationships (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       TEXT NOT NULL,
  bank_id         TEXT NOT NULL,
  project_id      TEXT NOT NULL,
  source_entity_id UUID NOT NULL REFERENCES entities(id),
  target_entity_id UUID NOT NULL REFERENCES entities(id),
  relation_type   TEXT NOT NULL,           -- RELATES_TO, DEPENDS_ON, CAUSED_BY, FIXED_BY, MENTIONED_IN, SUPERSEDES, CONTRADICTS, PREFERRED_OVER, PART_OF, USES
  valid_at        TIMESTAMPTZ NOT NULL,    -- When the relationship became true in the world
  invalid_at      TIMESTAMPTZ,             -- When it ceased being true (NULL = still valid)
  ingested_at     TIMESTAMPTZ DEFAULT NOW(), -- When we learned about it
  confidence      REAL DEFAULT 0.5,
  metadata        JSONB DEFAULT '{}',
  source_session_id TEXT,                  -- Session that produced this relationship
  source_fact_ids  UUID[]                  -- Supporting fact IDs
);

-- Extend facts table with hierarchical scopes + memory tier
ALTER TABLE facts ADD COLUMN IF NOT EXISTS session_id TEXT;
ALTER TABLE facts ADD COLUMN IF NOT EXISTS agent_id TEXT;
ALTER TABLE facts ADD COLUMN IF NOT EXISTS user_id TEXT;
ALTER TABLE facts ADD COLUMN IF NOT EXISTS memory_tier TEXT DEFAULT 'archival'; -- 'core' | 'archival' | 'recall'
ALTER TABLE facts ADD COLUMN IF NOT EXISTS entity_ids UUID[];      -- Linked entities
ALTER TABLE facts ADD COLUMN IF NOT EXISTS supersedes_fact_id UUID REFERENCES facts(id);
ALTER TABLE facts ADD COLUMN IF NOT EXISTS contradicted_by_fact_id UUID REFERENCES facts(id);
ALTER TABLE facts ADD COLUMN IF NOT EXISTS utility_score REAL DEFAULT 0; -- (helpful_injections / total_injections)
ALTER TABLE facts ADD COLUMN IF NOT EXISTS injection_count INTEGER DEFAULT 0;
ALTER TABLE facts ADD COLUMN IF NOT EXISTS helpful_count INTEGER DEFAULT 0;

-- Checkpoints for deterministic replay
CREATE TABLE checkpoints (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       TEXT NOT NULL,
  bank_id         TEXT NOT NULL,
  project_id      TEXT NOT NULL,
  session_id      TEXT NOT NULL,
  turn_number     INTEGER NOT NULL,
  state_json      JSONB NOT NULL,          -- Full agent state: messages, tool_calls, memory_reads, etc.
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (tenant_id, bank_id, project_id, session_id, turn_number)
);

-- Sleep-time compute job log
CREATE TABLE sleep_jobs (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       TEXT NOT NULL,
  bank_id         TEXT NOT NULL,
  project_id      TEXT NOT NULL,
  job_type        TEXT NOT NULL,           -- 'consolidate' | 'contradiction_detection' | 'concept_extraction' | 'fact_promotion'
  status          TEXT NOT NULL,           -- 'pending' | 'running' | 'completed' | 'failed'
  input_params    JSONB DEFAULT '{}',
  output_summary  JSONB,
  error_message   TEXT,
  started_at      TIMESTAMPTZ,
  completed_at    TIMESTAMPTZ,
  created_at      TIMESTAMPTZ DEFAULT NOW()
);
```

#### Indexes for Performance

```sql
-- Entity lookups
CREATE INDEX idx_entities_tenant_bank_project ON entities(tenant_id, bank_id, project_id);
CREATE INDEX idx_entities_name_type ON entities(name, type);
CREATE INDEX idx_entities_type ON entities(type);

-- Relationship traversals
CREATE INDEX idx_relationships_source ON relationships(source_entity_id);
CREATE INDEX idx_relationships_target ON relationships(target_entity_id);
CREATE INDEX idx_relationships_type ON relationships(relation_type);
CREATE INDEX idx_relationships_valid_at ON relationships(valid_at);
CREATE INDEX idx_relationships_tenant_bank_project ON relationships(tenant_id, bank_id, project_id);

-- Fact scoping
CREATE INDEX idx_facts_session ON facts(session_id);
CREATE INDEX idx_facts_agent ON facts(agent_id);
CREATE INDEX idx_facts_user ON facts(user_id);
CREATE INDEX idx_facts_tier ON facts(memory_tier);
CREATE INDEX idx_facts_utility ON facts(utility_score DESC);

-- Checkpoints
CREATE INDEX idx_checkpoints_session_turn ON checkpoints(session_id, turn_number);
```

---

### 2. Graphiti-Style Extraction Pipeline

Replace `distillSession` with a two-phase extraction:

#### Phase 1: Fact Extraction (existing, enhanced)
```typescript
// Input: conversation messages
// Output: facts with entity mentions identified
interface ExtractedFact {
  claim: string;
  confidence: number;
  importance: number;
  category: string;
  entities: ExtractedEntity[];  // {name, type, description}
  relationships: ExtractedRelationship[]; // {source, target, relation_type, valid_at}
  metadata: Record<string, any>;
}
```

#### Phase 2: Graph Construction
```typescript
async function buildGraphFromFacts(facts: ExtractedFact[], scope: Scope): Promise<GraphDelta> {
  // 1. Upsert entities (dedupe by name+type within project)
  // 2. Upsert relationships (bi-temporal: valid_at from fact context, ingested_at = now)
  // 3. Link facts to entities (fact.entity_ids = [...])
  // 4. Detect contradictions: same entity pair, CONTRADICTS relation_type
  // 5. Detect supersession: newer fact invalidates older (SUPERSEDES)
  // 6. Return delta: new_entities, updated_entities, new_relationships, contradictions, supersessions
}
```

#### Temporal Validity Rules
- `valid_at`: Extracted from conversation context (e.g., "We decided X on Tuesday" → valid_at = Tuesday)
- If no explicit time: `valid_at` = `ingested_at` (when we learned it)
- `invalid_at`: Set when a `SUPERSEDES` or `CONTRADICTS` relationship is created
- Queries default to `valid_at <= now() AND (invalid_at IS NULL OR invalid_at > now())`

---

### 3. Hierarchical Memory Scopes

All tables scoped by `(tenant_id, bank_id, project_id)` plus optional:

| Scope Level | Column | Use Case |
|-------------|--------|----------|
| Project | `project_id` | Default isolation (current behavior) |
| Session | `session_id` | Per-conversation facts, checkpoints |
| Agent | `agent_id` | Multi-agent shared memory (opencode, cursor, etc.) |
| User | `user_id` | Cross-project, cross-session user preferences |

#### Retrieval Strategy
```sql
-- Core memory (pinned): high importance, high utility, recent
SELECT * FROM facts
WHERE tenant_id=$1 AND bank_id=$2 AND project_id=$3
  AND memory_tier = 'core'
ORDER BY importance DESC, utility_score DESC;

-- Archival memory (searchable): all facts, hybrid search
SELECT * FROM facts
WHERE tenant_id=$1 AND bank_id=$2 AND project_id=$3
  AND memory_tier = 'archival'
  AND (session_id=$4 OR agent_id=$5 OR user_id=$6 OR true)
ORDER BY ts_rank_cd(to_tsvector('english', claim), plainto_tsquery($7)) + 
         (embedding <=> $8) * 0.5 DESC;

-- Recall memory (dynamic): retrieved per-query via hybrid search
-- Combines: BM25 (tsvector) + semantic (pgvector) + graph traversal (1-hop entities)
```

---

### 4. Three-Tier Memory Management

| Tier | Criteria | Injection Behavior | Retention |
|------|----------|-------------------|-----------|
| **Core** | `importance > 0.8 AND utility_score > 0.7 AND occurrence_count >= 3` | Auto-injected at session start + on relevant triggers | Permanent unless demoted |
| **Archival** | Default for all new facts | Retrieved via search only | Permanent |
| **Recall** | `utility_score < 0.2 AND injection_count > 10` | Not injected, search-only | Candidate for archival→recall demotion |

#### Promotion/Demotion Rules (Sleep-Time Compute)
```python
# Nightly consolidation job
for fact in archival_facts:
    fact.utility_score = fact.helpful_count / max(1, fact.injection_count)
    if fact.utility_score > 0.8 and fact.importance > 0.7:
        fact.memory_tier = 'core'
    elif fact.utility_score < 0.2 and fact.injection_count > 10:
        fact.memory_tier = 'recall'

# Contradiction detection
for entity_pair in entity_pairs_with_multiple_facts:
    conflicting = find_contradictions(entity_pair)
    if conflicting:
        create_relationship(CONTRADICTS, newer_fact, older_fact)
        older_fact.invalid_at = newer_fact.valid_at
        older_fact.contradicted_by_fact_id = newer_fact.id
```

---

### 5. Hybrid Search (Graphiti-Inspired)

```typescript
interface HybridSearchParams {
  query: string;
  scope: Scope;
  limit: number;
  weights?: { bm25: number; semantic: number; graph: number }; // default {1.0, 1.0, 0.5}
  tiers?: ('core' | 'archival' | 'recall')[]; // default ['core', 'archival']
  entity_types?: string[];
  relation_types?: string[];
  valid_at?: Date; // point-in-time query
}

async function hybridSearch(params: HybridSearchParams): Promise<SearchResult[]> {
  // 1. BM25: PostgreSQL tsvector on facts.claim
  // 2. Semantic: pgvector on facts.embedding (if available) or entities.embedding
  // 3. Graph: 1-hop traversal from query entities → related facts
  // 4. RRF (Reciprocal Rank Fusion) combine with weights
  // 5. Filter by tier, scope, temporal validity
  // 6. Return ranked facts with provenance (which method found it)
}
```

---

### 6. MCP Tool Extensions

Add to `mcp-server/index.ts`:

```typescript
// Graph search
{
  name: "search_graph",
  description: "Hybrid search over facts + entities + relationships",
  inputSchema: HybridSearchParams,
  handler: async (params) => hybridSearch(params)
}

// Entity-centric queries
{
  name: "get_entity",
  description: "Get entity with all facts, relationships, and temporal evolution",
  inputSchema: { entity_id: string; include_relationships?: boolean; hops?: number },
  handler: async (params) => getEntity(params)
}

{
  name: "get_relationships",
  description: "Get relationships for entity/entities with filters",
  inputSchema: { entity_ids: string[]; relation_types?: string[]; valid_at?: Date },
  handler: async (params) => getRelationships(params)
}

// Checkpointing
{
  name: "save_checkpoint",
  description: "Save full agent state for deterministic replay",
  inputSchema: { session_id: string; turn_number: number; state: any },
  handler: async (params) => saveCheckpoint(params)
}

{
  name: "load_checkpoint",
  description: "Load agent state from checkpoint",
  inputSchema: { session_id: string; turn_number: number },
  handler: async (params) => loadCheckpoint(params)
}

{
  name: "replay_from",
  description: "Replay session from checkpoint with same inputs",
  inputSchema: { session_id: string; from_turn: number; inputs: any[] },
  handler: async (params) => replayFrom(params)
}
```

---

### 7. Observability Integration (OpenTelemetry)

Emit spans from:
- **Plugin (capture)**: `capture.start`, `capture.extract`, `capture.import`, `capture.distill`, `capture.save_facts`
- **Hub API**: `import.receive`, `import.distill`, `import.save_facts`, `import.build_graph`
- **MCP Tools**: `recall.search`, `recall.inject`, `graph.search`, `graph.get_entity`, `checkpoint.save`, `checkpoint.load`
- **Sleep Jobs**: `sleep.consolidate`, `sleep.contradiction_detection`, `sleep.concept_extraction`

Span attributes: `tenant_id`, `bank_id`, `project_id`, `session_id`, `agent_id`, `user_id`, `fact_count`, `entity_count`, `relationship_count`, `latency_ms`, `token_count`, `cost_usd`.

---

### 8. Dashboard Metrics Endpoints

New HTTP endpoints on hub (port 3018 or new admin port):

```
GET /api/v1/metrics/capture     -- Capture pipeline health
GET /api/v1/metrics/recall      -- Recall pipeline health
GET /api/v1/metrics/facts       -- Fact quality distribution
GET /api/v1/metrics/graph       -- Graph statistics
GET /api/v1/metrics/sessions    -- Session health cards
GET /api/v1/metrics/sleep       -- Sleep job status
```

Each returns JSON for dashboard consumption.

---

## Consequences

### Positive
- **Temporal reasoning**: Answer "What did we believe about X on date Y?"
- **Multi-hop queries**: "What bugs relate to the auth refactor?" via graph traversal
- **Cross-session memory**: User preferences persist across projects/agents
- **Quality control**: Contradiction detection, utility scoring, automatic promotion
- **Observability**: Full pipeline metrics, fact quality tracking, session health
- **Replay/Debug**: Deterministic checkpointing for audit and debugging
- **Standards alignment**: Matches Zep/Graphiti, mem0, Letta patterns

### Negative
- **Schema complexity**: More tables, indexes, migration risk
- **Extraction cost**: Two-phase LLM extraction (fact + graph) increases token usage
- **Query complexity**: Hybrid search + graph traversal requires tuning
- **Operational burden**: Sleep jobs, contradiction resolution, tier management

### Mitigations
- Phase 1: Schema + extraction only (no graph search UI yet)
- Phase 2: Hierarchical scopes + MCP tools
- Phase 3: Dashboard + sleep jobs
- Phase 4: Graph visualization + proactive injection
- Feature flags: `ENABLE_GRAPH_EXTRACTION`, `ENABLE_HIERARCHICAL_SCOPES`, `ENABLE_SLEEP_JOBS`

---

## Implementation Phases

| Phase | Scope | Deliverable |
|-------|-------|-------------|
| **1** | Schema + Extraction | New tables, Graphiti extraction, basic hybrid search MCP tool |
| **2** | Hierarchical Scopes | session_id/agent_id/user_id on facts, scoped retrieval, cross-session user memory |
| **3** | Dashboard v1 | Capture/recall metrics, fact quality table, session health cards |
| **4** | Graph Visualization | Interactive KG explorer, entity pages, timeline view |
| **5** | Sleep-Time Compute | Nightly consolidation, contradiction detection, fact promotion/demotion |
| **6** | Proactive Injection | Semantic triggers, tool-call triggers, feedback loop |
| **7** | Phoenix Integration | OTel instrumentation, embedded traces, evaluation scorers |

---

## References

- [Graphiti: Temporal Knowledge Graphs for Agents](https://github.com/getzep/graphiti)
- [mem0: Hierarchical Memory Architecture](https://mem0.ai/library/agent-memory/graph-memory-solutions-ai-agents)
- [Letta: Virtual Context Management](https://www.letta.com/blog/memory-blocks/)
- [LangGraph: Checkpointing & Replay](https://langchain-ai.github.io/langgraph/concepts/memory/)
- [Phoenix: OpenTelemetry Observability](https://arize.com/docs/phoenix/)
- [LangSmith: Evaluation & Monitoring](https://docs.langchain.com/langsmith/observability)

---

**Next Action**: Begin Phase 1 implementation — schema migration + Graphiti extraction pipeline.