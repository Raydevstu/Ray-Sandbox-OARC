#!/usr/bin/env node
/**
 * scripts/mcp-memory-quality.mjs
 * 
 * Memory quality evaluation and improvement tool.
 * 
 * Evaluates the quality of facts stored in Ray Sandbox MCP memory,
 * identifies duplicates, low-confidence facts, and provides
 * recommendations for improvement.
 *
 * Usage:
 *   node scripts/mcp-memory-quality.mjs evaluate --query "..." --limit 10
 *   node scripts/mcp-memory-quality.mjs dedup-report
 *   node scripts/mcp-memory-quality.mjs confidence-report
 *
 * Requires MCP server running: http://localhost:4319/mcp
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  confidenceScore,
  importanceScore,
  evaluateRecallQuality,
  validateFact,
  repairFact,
  isDuplicate,
  markSeen,
  dedupStats,
  embeddingDistance,
} from '../lib/engine/memory-accuracy.mjs';

const MCP_URL = process.env.RAY_MCP_URL ?? 'http://localhost:4319/mcp';
const BANK_ID = process.env.RAY_MCP_BANK_ID ?? 'secondbrainog';
const PROJECT_ID = process.env.RAY_MCP_PROJECT_ID ?? 'SECOND-BRAIN';

let client = null;
let transport = null;

async function connect() {
  if (client) return client;
  client = new Client({ name: "ray-memory-quality", version: "1.0.0" });
  transport = new StreamableHTTPClientTransport(new URL(MCP_URL));
  await client.connect(transport);
  return client;
}

async function close() {
  try { await transport?.close(); } catch {}
  client = null;
  transport = null;
}

async function recallAll({ limit = 50 }) {
  const c = await connect();
  const res = await c.callTool({
    name: "recall",
    arguments: { bankId: BANK_ID, projectId: PROJECT_ID, query: "all facts", limit },
  });
  const text = res.content[0].text;
  const data = JSON.parse(text);
  return data.facts || [];
}

async function evaluateCmd({ query, limit }) {
  const facts = await recallAll({ limit });
  const result = evaluateRecallQuality({ query: query || "memory quality evaluation", facts });

  console.log(`\n=== Memory Quality Evaluation ===\n`);
  console.log(`Query: ${query || "memory quality evaluation"}`);
  console.log(`Facts evaluated: ${result.factCount}`);
  console.log(`Quality score: ${result.quality} / 1.0`);
  console.log(`Grade: ${result.grade.toUpperCase()}`);
  console.log(`\n--- Factors ---`);
  console.log(`  Avg confidence:    ${result.factors.avgConfidence}`);
  console.log(`  Duplicate rate:    ${result.factors.duplicateRate}`);
  console.log(`  Avg similarity:    ${result.factors.avgSimilarity}`);
  console.log(`  Structural rate:   ${result.factors.structuralRate}`);
  console.log(`  Freshness rate:    ${result.factors.freshnessRate}`);
  console.log(`\n--- Recommendations ---`);
  if (result.recommendations.length === 0) {
    console.log('  No issues detected - memory quality is healthy');
  } else {
    for (const r of result.recommendations) {
      console.log(`  - ${r}`);
    }
  }
  console.log(`\n--- Per-Fact Details ---`);
  for (const f of facts) {
    const conf = confidenceScore({ text: f.text, entities: f.entities ?? [], structural_nodes: f.metadata?.structural_nodes ?? [] });
    const imp = importanceScore({ confidence: f.confidence ?? 0.5, entities: f.entities ?? [], structuralNodes: f.metadata?.structural_nodes ?? [], tags: f.tags ?? [], scopes: f.scopes ?? {} });
    const dup = isDuplicate(f.text) ? 'DUPLICATE' : 'unique';
    markSeen(f.text);
    const sim = embeddingDistance(query || '', f.text);
    console.log(`  [${f.id.slice(-8)}] conf=${(f.confidence ?? 0.5).toFixed(2)} calcConf=${conf.toFixed(2)} imp=${imp.toFixed(2)} sim=${sim.toFixed(2)} ${dup} ${f.text.slice(0, 80)}${f.text.length > 80 ? '...' : ''}`);
  }
  console.log(`\n=== End of Report ===\n`);
}

async function dedupReportCmd() {
  const facts = await recallAll({ limit: 100 });
  const stats = dedupStats();
  console.log(`\n=== Deduplication Report ===\n`);
  console.log(`Total facts: ${facts.length}`);
  console.log(`Previously seen: ${stats.seenCount}`);
  
  const duplicates = [];
  const unique = [];
  for (const f of facts) {
    if (isDuplicate(f.text)) duplicates.push(f);
    else { unique.push(f); markSeen(f.text); }
  }
  
  console.log(`Unique: ${unique.length}`);
  console.log(`Duplicates: ${duplicates.length}`);
  console.log(`Duplicate rate: ${((duplicates.length / facts.length) * 100).toFixed(1)}%`);
  
  if (duplicates.length > 0) {
    console.log(`\n--- Duplicate Facts ---`);
    for (const f of duplicates) {
      console.log(`  [${f.id.slice(-8)}] ${f.text.slice(0, 100)}${f.text.length > 100 ? '...' : ''}`);
    }
  }
  console.log(`\n=== End of Report ===\n`);
}

async function confidenceReportCmd({ limit }) {
  const facts = await recallAll({ limit });
  console.log(`\n=== Confidence Report ===\n`);
  console.log(`Total facts: ${facts.length}`);
  
  const lowConf = [];
  const highConf = [];
  const withStructure = [];
  const withoutStructure = [];
  
  for (const f of facts) {
    const conf = confidenceScore({ text: f.text, entities: f.entities ?? [], structuralNodes: f.metadata?.structural_nodes ?? [] });
    if (conf < 0.4) lowConf.push({ ...f, calcConf: conf });
    if (conf > 0.7) highConf.push({ ...f, calcConf: conf });
    if (f.metadata?.structural_nodes?.length) withStructure.push(f);
    else withoutStructure.push(f);
  }
  
  console.log(`Low confidence (<0.4): ${lowConf.length}`);
  console.log(`High confidence (>0.7): ${highConf.length}`);
  console.log(`With structural nodes: ${withStructure.length}`);
  console.log(`Without structural nodes: ${withoutStructure.length}`);
  
  if (lowConf.length > 0) {
    console.log(`\n--- Low Confidence Facts ---`);
    for (const f of lowConf) {
      console.log(`  [${f.id.slice(-8)}] conf=${(f.confidence ?? 0.5).toFixed(2)} calc=${f.calcConf.toFixed(2)} ${f.text.slice(0, 100)}${f.text.length > 100 ? '...' : ''}`);
    }
  }
  console.log(`\n=== End of Report ===\n`);
}

const [cmd, ...rest] = process.argv.slice(2);

function getArg(name) {
  const eq = rest.find((a) => a.startsWith(`${name}=`));
  if (eq) return eq.slice(`${name}=`.length);
  const idx = rest.indexOf(`--${name}`);
  if (idx >= 0 && idx + 1 < rest.length) return rest[idx + 1];
  return undefined;
}

async function main() {
  try {
    switch (cmd) {
      case 'evaluate': {
        await evaluateCmd({ query: getArg('--query'), limit: parseInt(getArg('--limit') || '50') });
        break;
      }
      case 'dedup-report': {
        await dedupReportCmd();
        break;
      }
      case 'confidence-report': {
        await confidenceReportCmd({ limit: parseInt(getArg('--limit') || '50') });
        break;
      }
      default: {
        console.log('Usage: node scripts/mcp-memory-quality.mjs <evaluate|dedup-report|confidence-report> [--query "..."] [--limit N]');
        process.exit(1);
      }
    }
  } catch (e) {
    console.error(`❌ Quality evaluation error: ${e.message}`);
    process.exit(1);
  } finally {
    await close();
  }
}

main().catch((err) => {
  console.error(`❌ Fatal: ${err.message}`);
  process.exit(1);
});
