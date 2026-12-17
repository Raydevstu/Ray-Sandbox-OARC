#!/usr/bin/env npx tsx
/**
 * Migration: Add Temporal Knowledge Graph tables
 * Run with: npx tsx scripts/migrate-temporal-kg.ts
 */

import { Pool } from "pg";
import { config } from "dotenv";

config({ path: ".env.local" });

const DATABASE_URL = process.env.APEX_DATABASE_URL ?? "postgresql://hindsight:hindsight_local_only@127.0.0.1:5434/hindsight";

const pool = new Pool({ connectionString: DATABASE_URL });

const MIGRATION_DDL = `
-- ============================================
-- TEMPORAL KNOWLEDGE GRAPH MIGRATION
-- ============================================

-- 1. Entities table: typed nodes in the knowledge graph
CREATE TABLE IF NOT EXISTS entities (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       TEXT NOT NULL,
  bank_id         TEXT NOT NULL,
  project_id      TEXT NOT NULL DEFAULT 'default',
  name            TEXT NOT NULL,
  type            TEXT NOT NULL,
  description     TEXT,
  metadata        JSONB DEFAULT '{}',
  confidence      REAL DEFAULT 0.5,
  importance      REAL DEFAULT 0.5,
  occurrence_count INTEGER DEFAULT 1,
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  updated_at      TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (tenant_id, bank_id, project_id, name, type)
);

-- Indexes for entities
CREATE INDEX IF NOT EXISTS idx_entities_tenant_bank_project ON entities(tenant_id, bank_id, project_id);
CREATE INDEX IF NOT EXISTS idx_entities_name_type ON entities(name, type);
CREATE INDEX IF NOT EXISTS idx_entities_type ON entities(type);

-- 2. Relationships table: typed edges with bi-temporal validity
CREATE TABLE IF NOT EXISTS relationships (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       TEXT NOT NULL,
  bank_id         TEXT NOT NULL,
  project_id      TEXT NOT NULL DEFAULT 'default',
  source_entity_id UUID NOT NULL REFERENCES entities(id),
  target_entity_id UUID NOT NULL REFERENCES entities(id),
  relation_type   TEXT NOT NULL,
  valid_at        TIMESTAMPTZ NOT NULL,
  invalid_at      TIMESTAMPTZ,
  ingested_at     TIMESTAMPTZ DEFAULT NOW(),
  confidence      REAL DEFAULT 0.5,
  metadata        JSONB DEFAULT '{}',
  source_session_id TEXT,
  source_fact_ids  UUID[]
);

-- Indexes for relationships
CREATE INDEX IF NOT EXISTS idx_relationships_source ON relationships(source_entity_id);
CREATE INDEX IF NOT EXISTS idx_relationships_target ON relationships(target_entity_id);
CREATE INDEX IF NOT EXISTS idx_relationships_type ON relationships(relation_type);
CREATE INDEX IF NOT EXISTS idx_relationships_valid_at ON relationships(valid_at);
CREATE INDEX IF NOT EXISTS idx_relationships_tenant_bank_project ON relationships(tenant_id, bank_id, project_id);

-- 3. Extend facts table with hierarchical scopes + memory tier
ALTER TABLE facts ADD COLUMN IF NOT EXISTS session_id TEXT;
ALTER TABLE facts ADD COLUMN IF NOT EXISTS agent_id TEXT;
ALTER TABLE facts ADD COLUMN IF NOT EXISTS user_id TEXT;
ALTER TABLE facts ADD COLUMN IF NOT EXISTS memory_tier TEXT DEFAULT 'archival';
ALTER TABLE facts ADD COLUMN IF NOT EXISTS entity_ids UUID[];
ALTER TABLE facts ADD COLUMN IF NOT EXISTS supersedes_fact_id UUID;
ALTER TABLE facts ADD COLUMN IF NOT EXISTS contradicted_by_fact_id UUID;
ALTER TABLE facts ADD COLUMN IF NOT EXISTS utility_score REAL DEFAULT 0;
ALTER TABLE facts ADD COLUMN IF NOT EXISTS injection_count INTEGER DEFAULT 0;
ALTER TABLE facts ADD COLUMN IF NOT EXISTS helpful_count INTEGER DEFAULT 0;

-- Add foreign key for supersedes (self-referential)
DO $$ BEGIN
  ALTER TABLE facts ADD CONSTRAINT fk_facts_supersedes
    FOREIGN KEY (supersedes_fact_id) REFERENCES facts(id);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE facts ADD CONSTRAINT fk_facts_contradicted
    FOREIGN KEY (contradicted_by_fact_id) REFERENCES facts(id);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Indexes for hierarchical scopes
CREATE INDEX IF NOT EXISTS idx_facts_session ON facts(session_id);
CREATE INDEX IF NOT EXISTS idx_facts_agent ON facts(agent_id);
CREATE INDEX IF NOT EXISTS idx_facts_user ON facts(user_id);
CREATE INDEX IF NOT EXISTS idx_facts_tier ON facts(memory_tier);
CREATE INDEX IF NOT EXISTS idx_facts_utility ON facts(utility_score DESC);

-- 4. Checkpoints table for deterministic replay
CREATE TABLE IF NOT EXISTS checkpoints (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       TEXT NOT NULL,
  bank_id         TEXT NOT NULL,
  project_id      TEXT NOT NULL DEFAULT 'default',
  session_id      TEXT NOT NULL,
  turn_number     INTEGER NOT NULL,
  state_json      JSONB NOT NULL,
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (tenant_id, bank_id, project_id, session_id, turn_number)
);

CREATE INDEX IF NOT EXISTS idx_checkpoints_session_turn ON checkpoints(session_id, turn_number);

-- 5. Sleep-time compute job log
CREATE TABLE IF NOT EXISTS sleep_jobs (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       TEXT NOT NULL,
  bank_id         TEXT NOT NULL,
  project_id      TEXT NOT NULL DEFAULT 'default',
  job_type        TEXT NOT NULL,
  status          TEXT NOT NULL,
  input_params    JSONB DEFAULT '{}',
  output_summary  JSONB,
  error_message   TEXT,
  started_at      TIMESTAMPTZ,
  completed_at    TIMESTAMPTZ,
  created_at      TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sleep_jobs_status ON sleep_jobs(status);
CREATE INDEX IF NOT EXISTS idx_sleep_jobs_type ON sleep_jobs(job_type);
CREATE INDEX IF NOT EXISTS idx_sleep_jobs_tenant_bank_project ON sleep_jobs(tenant_id, bank_id, project_id);

-- 6. Add pgvector extension if available (for semantic search)
-- Note: Requires pgvector extension installed in PostgreSQL
-- CREATE EXTENSION IF NOT EXISTS vector;

-- 7. Add embedding column to entities for semantic search (when pgvector available)
-- ALTER TABLE entities ADD COLUMN IF NOT EXISTS embedding vector(128);
-- CREATE INDEX IF NOT EXISTS idx_entities_embedding ON entities USING ivfflat (embedding vector_cosine_ops) WITH (lists = 100);

-- 8. Create updated_at trigger function
CREATE OR REPLACE FUNCTION update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ language 'plpgsql';

-- Apply trigger to entities
DROP TRIGGER IF EXISTS update_entities_updated_at ON entities;
CREATE TRIGGER update_entities_updated_at
  BEFORE UPDATE ON entities
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
`;

async function runMigration() {
  console.log("🔄 Running Temporal Knowledge Graph migration...");
  console.log(`📊 Database: ${DATABASE_URL}`);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    
    // Execute migration
    await client.query(MIGRATION_DDL);
    
    await client.query("COMMIT");
    console.log("✅ Migration completed successfully!");
    
    // Verify tables exist
    const tables = await client.query(`
      SELECT table_name 
      FROM information_schema.tables 
      WHERE table_schema = 'public' 
      AND table_name IN ('entities', 'relationships', 'checkpoints', 'sleep_jobs')
      ORDER BY table_name
    `);
    
    console.log("\n📋 Created tables:");
    for (const row of tables.rows) {
      console.log(`  - ${row.table_name}`);
    }
    
    // Verify facts columns
    const factCols = await client.query(`
      SELECT column_name 
      FROM information_schema.columns 
      WHERE table_name = 'facts' 
      AND column_name IN ('session_id', 'agent_id', 'user_id', 'memory_tier', 'entity_ids', 'supersedes_fact_id', 'contradicted_by_fact_id', 'utility_score', 'injection_count', 'helpful_count')
      ORDER BY column_name
    `);
    
    console.log("\n📋 Added columns to facts:");
    for (const row of factCols.rows) {
      console.log(`  - ${row.column_name}`);
    }
    
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("❌ Migration failed:", error);
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

runMigration().catch(() => process.exit(1));