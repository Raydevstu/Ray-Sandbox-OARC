#!/usr/bin/env npx tsx
/**
 * Migration Step 2: Extend facts table with hierarchical scopes + memory tier
 */

import { Pool } from "pg";

const DATABASE_URL = "postgresql://hindsight:hindsight_local_only@127.0.0.1:5434/hindsight";

const pool = new Pool({ connectionString: DATABASE_URL });

const STEP2_DDL = `
-- ============================================
-- STEP 2: Extend facts table with hierarchical scopes + memory tier
-- ============================================

-- Add hierarchical scope columns
ALTER TABLE facts ADD COLUMN IF NOT EXISTS session_id TEXT;
ALTER TABLE facts ADD COLUMN IF NOT EXISTS agent_id TEXT;
ALTER TABLE facts ADD COLUMN IF NOT EXISTS user_id TEXT;
ALTER TABLE facts ADD COLUMN IF NOT EXISTS memory_tier TEXT DEFAULT 'archival';
ALTER TABLE facts ADD COLUMN IF NOT EXISTS entity_ids UUID[];
ALTER TABLE facts ADD COLUMN IF NOT EXISTS supersedes_fact_id TEXT;  -- Reference to facts.id (text PK)
ALTER TABLE facts ADD COLUMN IF NOT EXISTS contradicted_by_fact_id TEXT;
ALTER TABLE facts ADD COLUMN IF NOT EXISTS utility_score REAL DEFAULT 0;
ALTER TABLE facts ADD COLUMN IF NOT EXISTS injection_count INTEGER DEFAULT 0;
ALTER TABLE facts ADD COLUMN IF NOT EXISTS helpful_count INTEGER DEFAULT 0;

-- Add foreign key constraints (facts uses composite PK: tenant_id, bank_id, id, revision)
-- We'll use a simpler approach: just add the columns, FK constraints handled at application level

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
`;

async function runMigration() {
  console.log("🔄 Running Step 2: Facts extensions + Checkpoints + Sleep Jobs...");
  console.log(`📊 Database: ${DATABASE_URL}`);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(STEP2_DDL);
    await client.query("COMMIT");
    console.log("✅ Step 2 completed!");
    
    // Verify columns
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
    
    const tables = await client.query(`
      SELECT table_name FROM information_schema.tables 
      WHERE table_schema = 'public' AND table_name IN ('checkpoints', 'sleep_jobs')
      ORDER BY table_name
    `);
    console.log("\n📋 Tables:", tables.rows.map(r => r.table_name).join(", "));
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("❌ Step 2 failed:", error);
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

runMigration().catch(() => process.exit(1));