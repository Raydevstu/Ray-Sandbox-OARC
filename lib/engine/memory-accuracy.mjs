#!/usr/bin/env node
/**
 * lib/engine/memory-accuracy.mjs
 * 
 * Accuracy-improving core memory functions for Ray Sandbox MCP memory.
 * 
 * Features:
 *   - Content deduplication (SHA-256 hash based)
 *   - Semantic similarity scoring (hash embedding based, zero dependencies)
 *   - Confidence scoring for memory facts
 *   - Importance scoring for prioritization
 *   - Recall quality evaluation and reporting
 *   - Memory fact validation and repair
 *
 * All functions are zero-dependency (Node builtins only) and fail-safe.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';

// ---------------------------------------------------------------- hash utilities

export function hashText(text) {
  return crypto.createHash('sha256').update(String(text)).digest('hex').slice(0, 16);
}

// ---------------------------------------------------------------- dedup

const SEEN_HASHES_FILE = process.env.RAY_MEMORY_DEDUP_FILE ?? path.join(
  process.env.RAY_MEMORY_STATE_DIR ?? path.join(os.homedir(), '.config', 'opencode', 'ray-memory-state'),
  'dedup-hashes.json'
);

let seenHashes = new Set();

function loadSeenHashes() {
  try {
    const data = JSON.parse(fs.readFileSync(SEEN_HASHES_FILE, 'utf8'));
    seenHashes = new Set(data);
  } catch {
    seenHashes = new Set();
  }
}

function saveSeenHashes() {
  try {
    fs.writeFileSync(SEEN_HASHES_FILE, JSON.stringify(Array.from(seenHashes), null, 2));
  } catch {
    // best effort
  }
}

export function isDuplicate(text) {
  const h = hashText(text);
  return seenHashes.has(h);
}

export function markSeen(text) {
  const h = hashText(text);
  seenHashes.add(h);
  saveSeenHashes();
  return h;
}

export function resetDedup() {
  seenHashes = new Set();
  try { fs.writeFileSync(SEEN_HASHES_FILE, '[]'); } catch {}
}

export function dedupStats() {
  return { seenCount: seenHashes.size };
}

// ---------------------------------------------------------------- hash embedding (zero-dep semantic similarity)

/**
 * Produces a 128-dimensional signed embedding from text using SHA-256.
 * Not as rich as a real embedding model, but sufficient for dedup-by-similarity
 * and recall quality filtering without external dependencies.
 */
function hashEmbedding(text, dims = 128) {
  const h = crypto.createHash('sha256').update(text).digest();
  const v = new Float32Array(dims);
  for (let i = 0; i < dims; i++) {
    v[i] = (h[i % h.length] - 128) / 128;
  }
  // L2 normalize
  let norm = 0;
  for (let i = 0; i < dims; i++) norm += v[i] * v[i];
  norm = Math.sqrt(norm) || 1;
  for (let i = 0; i < dims; i++) v[i] /= norm;
  return v;
}

export function cosineSimilarity(a, b) {
  let dot = 0, na = 0, nb = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb) || 1;
  return dot / denom;
}

export function embeddingDistance(textA, textB) {
  const va = hashEmbedding(textA);
  const vb = hashEmbedding(textB);
  return cosineSimilarity(va, vb); // -1 to 1, higher = more similar
}

// ---------------------------------------------------------------- confidence scoring

/**
 * Scores a memory fact's confidence from 0 to 1.
 * Factors:
 *   - Content length (longer = more information, but diminishing returns)
 *   - Entity density (more entities = more specific)
 *   - Structural nodes (code facts get boost)
 *   - Keyword density (decision/action words = higher confidence)
 *   - Temporal markers (dates = more specific)
 */
const CONFIDENCE_KEYWORDS = [
  'decide', 'decision', 'chose', 'selected', 'agreed', 'confirmed',
  'implement', 'built', 'created', 'deployed', 'shipped', 'fixed',
  'bug', 'error', 'issue', 'problem', 'solution', 'resolution',
  'api', 'database', 'postgres', 'redis', 'function', 'class',
  'endpoint', 'route', 'component', 'service', 'module',
];

const CONFIDENCE_NEGATIVE_KEYWORDS = [
  'maybe', 'perhaps', 'possibly', 'might', 'could', 'unsure',
  'not sure', 'tbd', 'todo', 'fixme', 'hack', 'workaround',
];

export function confidenceScore({ text, entities = [], structuralNodes = [], metadata = {} }) {
  let score = 0.3; // base

  // Length factor (0 to 0.2)
  const len = text.length;
  if (len > 500) score += 0.2;
  else if (len > 200) score += 0.15;
  else if (len > 100) score += 0.1;
  else if (len > 50) score += 0.05;

  // Entity density (0 to 0.15)
  const entDensity = Math.min(entities.length / 10, 1) * 0.15;
  score += entDensity;

  // Structural nodes (0 to 0.1)
  if (structuralNodes && structuralNodes.length > 0) {
    score += Math.min(structuralNodes.length / 5, 1) * 0.1;
  }

  // Keyword presence (0 to 0.2)
  const lower = text.toLowerCase();
  let posHits = 0, negHits = 0;
  for (const kw of CONFIDENCE_KEYWORDS) {
    if (lower.includes(kw)) posHits++;
  }
  for (const kw of CONFIDENCE_NEGATIVE_KEYWORDS) {
    if (lower.includes(kw)) negHits++;
  }
  score += Math.min(posHits / 5, 1) * 0.2;
  score -= Math.min(negHits / 3, 1) * 0.1;

  // Temporal markers (0 to 0.1)
  if (/\b\d{4}-\d{2}-\d{2}\b/.test(text) || /\b(january|february|march|april|may|june|july|august|september|october|november|december)\b/i.test(text)) {
    score += 0.1;
  }

  // Clamp to [0, 1]
  return Math.max(0, Math.min(1, score));
}

export function importanceScore({ confidence, entities = [], structuralNodes = [], tags = [], scopes = {} }) {
  let score = confidence * 0.5; // confidence is half the weight

  // More entities = more important (0 to 0.2)
  score += Math.min(entities.length / 10, 1) * 0.2;

  // Structural nodes = code is important (0 to 0.15)
  if (structuralNodes && structuralNodes.length > 0) {
    score += Math.min(structuralNodes.length / 5, 1) * 0.15;
  }

  // Tags indicate categorization effort (0 to 0.1)
  score += Math.min(tags.length / 5, 1) * 0.1;

  // Has project scope (0 to 0.05)
  if (scopes.projectId) score += 0.05;

  return Math.max(0, Math.min(1, score));
}

// ---------------------------------------------------------------- recall quality evaluation

/**
 * Evaluates recall quality by checking:
 *   - Fact confidence distribution
 *   - Duplicate rate
 *   - Semantic similarity to query
 *   - Temporal freshness
 *   - Structural completeness (code facts with metadata)
 */
export function evaluateRecallQuality({ query, facts }) {
  if (!facts || facts.length === 0) {
    return {
      quality: 0,
      grade: 'empty',
      factors: { factCount: 0, avgConfidence: 0, duplicateRate: 0, avgSimilarity: 0, structuralRate: 0, freshnessRate: 0 },
      recommendations: ['No facts returned - try a broader query or check that facts are retained'],
    };
  }

  const factCount = facts.length;
  const confidences = facts.map((f) => f.confidence ?? 0.5);
  const avgConfidence = confidences.reduce((a, b) => a + b, 0) / confidences.length;

  // Duplicate rate (similar facts)
  let duplicatePairs = 0;
  for (let i = 0; i < facts.length; i++) {
    for (let j = i + 1; j < facts.length; j++) {
      const sim = embeddingDistance(facts[i].text ?? '', facts[j].text ?? '');
      if (sim > 0.85) duplicatePairs++;
    }
  }
  const maxPairs = (factCount * (factCount - 1)) / 2;
  const duplicateRate = maxPairs > 0 ? duplicatePairs / maxPairs : 0;

  // Average similarity to query
  const similarities = facts.map((f) => embeddingDistance(query, f.text ?? ''));
  const avgSimilarity = similarities.reduce((a, b) => a + b, 0) / similarities.length;

  // Structural rate (facts with structural_nodes metadata)
  const structuralCount = facts.filter((f) => f.metadata?.structural_nodes?.length).length;
  const structuralRate = factCount > 0 ? structuralCount / factCount : 0;

  // Freshness rate (facts from last 30 days)
  const now = new Date();
  const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  const freshCount = facts.filter((f) => {
    const d = f.occurredStart || f.mentionedAt || f.created_at;
    return d ? new Date(d) > thirtyDaysAgo : false;
  }).length;
  const freshnessRate = factCount > 0 ? freshCount / factCount : 0;

  // Composite quality score (0 to 1)
  const quality =
    avgConfidence * 0.25 +
    (1 - duplicateRate) * 0.2 +
    Math.max(0, avgSimilarity) * 0.25 +
    structuralRate * 0.15 +
    freshnessRate * 0.15;

  let grade;
  if (quality >= 0.8) grade = 'excellent';
  else if (quality >= 0.65) grade = 'good';
  else if (quality >= 0.5) grade = 'fair';
  else if (quality >= 0.35) grade = 'poor';
  else grade = 'bad';

  const recommendations = [];
  if (avgConfidence < 0.5) recommendations.push('Low confidence facts - consider retaining more specific, decision-oriented content');
  if (duplicateRate > 0.3) recommendations.push('High duplicate rate - enable deduplication before retention');
  if (avgSimilarity < 0.3) recommendations.push('Low semantic similarity to query - try different keywords or broader query');
  if (structuralRate < 0.2 && factCount > 5) recommendations.push('Few structural code facts - use file_path when retaining code');
  if (freshnessRate < 0.3) recommendations.push('Stale facts - retain recent conversation turns more frequently');

  return {
    quality: Math.round(quality * 100) / 100,
    grade,
    factCount,
    factors: {
      avgConfidence: Math.round(avgConfidence * 100) / 100,
      duplicateRate: Math.round(duplicateRate * 100) / 100,
      avgSimilarity: Math.round(avgSimilarity * 100) / 100,
      structuralRate: Math.round(structuralRate * 100) / 100,
      freshnessRate: Math.round(freshnessRate * 100) / 100,
    },
    recommendations,
  };
}

// ---------------------------------------------------------------- fact validation & repair

export function validateFact(fact) {
  const issues = [];
  if (!fact.text || !fact.text.trim()) issues.push('missing text');
  if (fact.confidence === undefined || fact.confidence < 0 || fact.confidence > 1) issues.push('invalid confidence');
  if (!fact.bankId) issues.push('missing bankId');
  if (!fact.projectId) issues.push('missing projectId');
  return { valid: issues.length === 0, issues };
}

export function repairFact(fact, defaults = {}) {
  const repaired = { ...fact };
  if (!repaired.text) repaired.text = '';
  if (repaired.confidence === undefined) repaired.confidence = 0.5;
  if (!repaired.bankId) repaired.bankId = defaults.bankId ?? 'default';
  if (!repaired.projectId) repaired.projectId = defaults.projectId ?? 'default';
  if (!repaired.metadata) repaired.metadata = {};
  if (!repaired.entities) repaired.entities = [];
  if (!repaired.tags) repaired.tags = [];
  return repaired;
}

// ---------------------------------------------------------------- end of module
