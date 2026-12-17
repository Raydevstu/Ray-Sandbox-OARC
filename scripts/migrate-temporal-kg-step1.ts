#!/usr/bin/env npx tsx
/**
 * Migration Step 1: Create kg_entities and kg_relationships tables
 * (renamed to avoid conflict with existing entities table)
 */

import { Pool } from "pg";

const DATABASE_URL = "postgresql://hindsight:hindsight_local_only@127.0.0.1:5434/hindsight";

const pool = new Pool({ connectionString: DATABASE_URL });

const STEP1_DDL = `
-- ============================================
-- STEP 1: KG Entities and Relationships (Temporal Knowledge Graph)
-- ============================================

-- 1. KG Entities table: typed nodes in the knowledge graph
CREATE TABLE IF NOT EXISTS kg_entities (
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

-- Indexes for kg_entities
CREATE INDEX IF NOT EXISTS idx_kg_entities_tenant_bank_project ON kg_entities(tenant_id, bank_id, project_id);
CREATE INDEX IF NOT EXISTS idx_kg_entities_name_type ON kg_entities(name, type);
CREATE INDEX IF NOT EXISTS idx_kg_entities_type ON kg_entities(type);

-- 2. KG Relationships table: typed edges with bi-temporal validity
CREATE TABLE IF NOT EXISTS kg_relationships (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       TEXT NOT NULL,
  bank_id         TEXT NOT NULL,
  project_id      TEXT NOT NULL DEFAULT 'default',
  source_entity_id UUID NOT NULL REFERENCES kg_entities(id),
  target_entity_id UUID NOT NULL REFERENCES kg_entities(id),
  relation_type   TEXT NOT NULL,
  valid_at        TIMESTAMPTZ NOT NULL,
  invalid_at      TIMESTAMPTZ,
  ingested_at     TIMESTAMPTZ DEFAULT NOW(),
  confidence      REAL DEFAULT 0.5,
  metadata        JSONB DEFAULT '{}',
  source_session_id TEXT,
  source_fact_ids  UUID[]
);

-- Indexes for kg_relationships
CREATE INDEX IF NOT EXISTS idx_kg_relationships_source ON kg_relationships(source_entity_id);
CREATE INDEX IF NOT EXISTS idx_kg_relationships_target ON kg_relationships(target_entity_id);
CREATE INDEX IF NOT EXISTS idx_kg_relationships_type ON kg_relationships(relation_type);
CREATE INDEX IF NOT EXISTS idx_kg_relationships_valid_at ON kg_relationships(valid_at);
CREATE INDEX IF NOT EXISTS idx_kg_relationships_tenant_bank_project ON kg_relationships(tenant_id, bank_id, project_id);

-- 3. Updated_at trigger function
CREATE OR REPLACE FUNCTION update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ language 'plpgsql';

-- Apply trigger to kg_entities
DROP TRIGGER IF EXISTS update_kg_entities_updated_at ON kg_entities;
CREATE TRIGGER update_kg_entities_updated_at
  BEFORE UPDATE ON kg_entities
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
`;

async function runMigration() {
  console.log("🔄 Running Step 1: KG Entities & Relationships...");
  console.log(`📊 Database: ${DATABASE_URL}`);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(STEP1_DDL);
    await client.query("COMMIT");
    console.log("✅ Step 1 completed!");
    
    const tables = await client.query(`
      SELECT table_name FROM information_schema.tables 
      WHERE table_schema = 'public' AND table_name IN ('kg_entities', 'kg_relationships')
      ORDER BY table_name
    `);
    console.log("\n📋 Tables:", tables.rows.map(r => r.table_name).join(", "));
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("❌ Step 1 failed:", error);
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

runMigration().catch(() => process.exit(1));