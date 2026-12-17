import { buildInvestigation, type Investigation } from "./investigations";
import type { SessionEvent } from "./investigations";

export interface DistilledFact {
  entity: string;
  category: "architecture" | "workflow" | "dependency" | "risk" | "failure" | "solution" | "decision" | "implementation" | "progress" | "success" | "goal";
  content: string;
  confidence: number;
  importance: number;
  occurrences: number;
  // New fields for hierarchical scopes and graph
  session_id?: string;
  agent_id?: string;
  user_id?: string;
  memory_tier?: "core" | "archival" | "recall";
  entity_ids?: string[];  // UUIDs of linked kg_entities
  supersedes_fact_id?: string;
  contradicted_by_fact_id?: string;
  utility_score?: number;
  injection_count?: number;
  helpful_count?: number;
}

export interface ExtractedEntity {
  name: string;
  type: "Person" | "Project" | "Concept" | "Bug" | "Feature" | "File" | "Tool" | "Decision" | "Error" | "Preference" | "Other";
  description?: string;
  confidence: number;
}

export interface ExtractedRelationship {
  source_entity: string;  // entity name
  target_entity: string;  // entity name
  relation_type: "RELATES_TO" | "DEPENDS_ON" | "CAUSED_BY" | "FIXED_BY" | "MENTIONED_IN" | "SUPERSEDES" | "CONTRADICTS" | "PREFERRED_OVER" | "PART_OF" | "USES";
  valid_at: string;  // ISO timestamp
  confidence: number;
  metadata?: Record<string, any>;
}

export interface GraphExtractionResult {
  facts: DistilledFact[];
  entities: ExtractedEntity[];
  relationships: ExtractedRelationship[];
}

function entityFromFiles(files: string[]): string {
  const counts = new Map<string, number>();
  for (const f of files) {
    const base = f.split("/").pop() ?? f;
    const name = base.replace(/\.(ts|tsx|js|jsx)$/i, "");
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  let best = "general";
  let bestN = 0;
  for (const [k, v] of counts) {
    if (v > bestN) {
      best = k;
      bestN = v;
    }
  }
  return best;
}

function categoryFor(task: string, hasResolution: boolean): DistilledFact["category"] {
  if (hasResolution) return "solution";
  if (/\b(fail|error|bug|timeout|logout|crash|race|expired)\b/i.test(task)) return "failure";
  return "workflow";
}

function localImportance(entity: string, content: string, confidence: number, occurrences: number): number {
  const arch = Math.min(40, entity.length > 4 ? 22 + Math.min(18, entity.length) : 10);
  const dep = Math.min(25, occurrences * 8);
  const freq = Math.min(20, occurrences * 6);
  const conf = Math.round(confidence * 10);
  const total = arch + dep + freq + 8 + conf;
  if (!content || !content.trim()) return 5;
  return Math.max(0, Math.min(100, Math.round(total)));
}

export function extractFacts(inv: Investigation): DistilledFact[] {
  const entity = entityFromFiles(inv.filesTouched);
  const hasResolution = Boolean(inv.resolution);
  const category = categoryFor(inv.task, hasResolution);
  const parts = [inv.task.trim(), inv.filesTouched.length > 0 ? `files: ${inv.filesTouched.join(", ")}` : ""];
  if (inv.resolution) parts.push(`resolution: ${inv.resolution}`);
  if (inv.findings.length > 0) parts.push(`findings: ${inv.findings.join("; ")}`);
  const content = parts.filter(Boolean).join(" — ");
  const confidence = hasResolution ? 0.8 : 0.55;
  return [
    {
      entity,
      category,
      content,
      confidence,
      importance: localImportance(entity, content, confidence, 1),
      occurrences: 1,
    },
  ];
}

const ENTITY_BLACKLIST = new Set([
  "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday",
  "January", "February", "March", "April", "May", "June", "July", "August",
  "September", "October", "November", "December", "I", "The", "This", "That",
  "They", "She", "He", "We", "You", "It", "But", "And", "So", "Because",
  "User", "Assistant", "System", "We", "Our", "The", "A", "An", "In", "On",
  "At", "To", "For", "With", "By", "From", "As", "Is", "Are", "Was", "Were",
  "Been", "Being", "Have", "Has", "Had", "Do", "Does", "Did", "Will", "Would",
  "Could", "Should", "May", "Might", "Must", "Can", "Shall", "Ought", "Need",
  "Dare", "Used", "Using", "Use", "Get", "Got", "Getting", "Make", "Made",
  "Making", "Take", "Took", "Taken", "Come", "Came", "Coming", "Go", "Went",
  "Gone", "Going", "See", "Saw", "Seen", "Know", "Knew", "Known", "Think",
  "Thought", "Say", "Said", "Tell", "Told", "Give", "Gave", "Given", "Find",
  "Found", "Look", "Looked", "Want", "Wanted", "Need", "Needed", "Try", "Tried",
  "Work", "Worked", "Working", "Call", "Called", "Calling", "Ask", "Asked",
  "Seem", "Seemed", "Feel", "Felt", "Become", "Became", "Leave", "Left",
  "Put", "Put", "Put", "Mean", "Meant", "Keep", "Kept", "Let", "Let", "Begin",
  "Began", "Begun", "Start", "Started", "Start", "End", "Ended", "End",
  "Continue", "Continued", "Change", "Changed", "Change", "Help", "Helped",
  "Help", "Talk", "Talked", "Turn", "Turned", "Turn", "Move", "Moved", "Move",
  "Live", "Lived", "Live", "Believe", "Believed", "Bring", "Brought", "Bring",
  "Happen", "Happened", "Happen", "Write", "Wrote", "Written", "Provide",
  "Provided", "Provide", "Sit", "Sat", "Sat", "Stand", "Stood", "Stood",
  "Lose", "Lost", "Lost", "Pay", "Paid", "Paid", "Meet", "Met", "Met",
  "Include", "Included", "Include", "Continue", "Continued", "Continue",
  "Set", "Set", "Set", "Learn", "Learned", "Learnt", "Change", "Changed",
  "Lead", "Led", "Led", "Understand", "Understood", "Understand", "Watch",
  "Watched", "Watched", "Follow", "Followed", "Follow", "Stop", "Stopped",
  "Stop", "Create", "Created", "Create", "Speak", "Spoke", "Spoken", "Read",
  "Read", "Read", "Allow", "Allowed", "Allow", "Add", "Added", "Add",
  "Spend", "Spent", "Spent", "Grow", "Grew", "Grown", "Open", "Opened",
  "Opened", "Walk", "Walked", "Walked", "Win", "Won", "Won", "Offer", "Offered",
  "Offer", "Remember", "Remembered", "Remember", "Love", "Loved", "Loved",
  "Consider", "Considered", "Consider", "Appear", "Appeared", "Appear",
  "Buy", "Bought", "Bought", "Wait", "Waited", "Waited", "Serve", "Served",
  "Served", "Die", "Died", "Died", "Send", "Sent", "Sent", "Expect", "Expected",
  "Expect", "Build", "Built", "Built", "Stay", "Stayed", "Stayed", "Fall", "Fell",
  "Fallen", "Cut", "Cut", "Cut", "Reach", "Reached", "Reached", "Kill", "Killed",
  "Killed", "Remain", "Remained", "Remain"
]);

/**
 * Deterministic entity extraction (fallback when LLM unavailable)
 * Mirrors the MCP server's extractEntities but returns typed entities
 */
function extractEntitiesDeterministic(text: string): ExtractedEntity[] {
  const found = new Map<string, ExtractedEntity>();
  
  // Capitalized phrases (potential entities)
  const caps = text.match(/\b([A-Z][a-zA-Z0-9]*(?:\s+[A-Z][a-zA-Z0-9]*)*)\b/g) ?? [];
  for (const c of caps) {
    const first = c.split(" ")[0];
    if (ENTITY_BLACKLIST.has(first)) continue;
    if (!found.has(c)) {
      found.set(c, { name: c, type: "Concept", confidence: 0.5 });
    }
  }
  
  // Quoted strings
  const quoted = text.match(/"([^"]{2,40})"/g) ?? [];
  for (const qstr of quoted) {
    const name = qstr.replace(/"/g, "");
    if (!found.has(name)) {
      found.set(name, { name, type: "Concept", confidence: 0.6 });
    }
  }
  
  // Tech keywords
  const techMatches = text.match(
    /\b(python|javascript|typescript|react|vue|rust|golang|postgres|postgresql|redis|valkey|docker|kubernetes|tensorflow|pytorch|pandas|nextjs|tailwind|git|github|gitlab|api|rest|graphql|mcp|llm|rag|agent)\b/gi
  ) ?? [];
  for (const t of techMatches) {
    const name = t.charAt(0).toUpperCase() + t.slice(1).toLowerCase();
    if (!found.has(name)) {
      found.set(name, { name, type: "Tool", confidence: 0.7 });
    }
  }
  
  // Error patterns
  const errorMatches = text.match(/\b([A-Z][a-zA-Z]*Error|Exception|Timeout|Failure)\b/g) ?? [];
  for (const e of errorMatches) {
    if (!found.has(e)) {
      found.set(e, { name: e, type: "Error", confidence: 0.8 });
    }
  }
  
  // Bug/issue patterns
  const bugMatches = text.match(/\b(bug|issue|defect|regression)\s+#?(\d+)/gi) ?? [];
  for (const b of bugMatches) {
    if (!found.has(b)) {
      found.set(b, { name: b, type: "Bug", confidence: 0.9 });
    }
  }
  
  return Array.from(found.values()).slice(0, 15);
}

/**
 * Deterministic relationship extraction (fallback)
 */
function extractRelationshipsDeterministic(text: string, entities: ExtractedEntity[]): ExtractedRelationship[] {
  const relationships: ExtractedRelationship[] = [];
  const entityNames = entities.map(e => e.name.toLowerCase());
  const now = new Date().toISOString();
  
  // Pattern: X caused Y / X led to Y / X resulted in Y
  const causalPatterns = [
    { regex: /\b(\w+(?:\s+\w+)?)\s+(?:caused|led to|resulted in|triggered)\s+(\w+(?:\s+\w+)?)/gi, type: "CAUSED_BY" },
    { regex: /\b(\w+(?:\s+\w+)?)\s+(?:fixed|resolved|solved)\s+(\w+(?:\s+\w+)?)/gi, type: "FIXED_BY" },
    { regex: /\b(\w+(?:\s+\w+)?)\s+(?:depends on|requires|needs)\s+(\w+(?:\s+\w+)?)/gi, type: "DEPENDS_ON" },
    { regex: /\b(\w+(?:\s+\w+)?)\s+(?:mentioned in|referenced in|discussed in)\s+(\w+(?:\s+\w+)?)/gi, type: "MENTIONED_IN" },
    { regex: /\b(\w+(?:\s+\w+)?)\s+(?:supersedes|replaces|replaced)\s+(\w+(?:\s+\w+)?)/gi, type: "SUPERSEDES" },
    { regex: /\b(\w+(?:\s+\w+)?)\s+(?:contradicts|conflicts with)\s+(\w+(?:\s+\w+)?)/gi, type: "CONTRADICTS" },
    { regex: /\b(\w+(?:\s+\w+)?)\s+(?:preferred over|chose over|selected over)\s+(\w+(?:\s+\w+)?)/gi, type: "PREFERRED_OVER" },
    { regex: /\b(\w+(?:\s+\w+)?)\s+(?:part of|belongs to|in)\s+(\w+(?:\s+\w+)?)/gi, type: "PART_OF" },
    { regex: /\b(\w+(?:\s+\w+)?)\s+(?:uses|used|using)\s+(\w+(?:\s+\w+)?)/gi, type: "USES" },
  ];
  
  for (const pattern of causalPatterns) {
    let match;
    while ((match = pattern.regex.exec(text)) !== null) {
      const source = match[1].trim();
      const target = match[2].trim();
      if (entityNames.includes(source.toLowerCase()) || entityNames.includes(target.toLowerCase())) {
        relationships.push({
          source_entity: source,
          target_entity: target,
          relation_type: pattern.type as any,
          valid_at: now,
          confidence: 0.6,
        });
      }
    }
  }
  
  return relationships.slice(0, 10);
}

/**
 * LLM-based extraction (when available)
 * This would call an LLM to extract structured entities and relationships
 */
async function extractWithLLM(text: string, task: string): Promise<GraphExtractionResult | null> {
  // TODO: Implement LLM extraction when LLM client is available
  // For now, return null to use deterministic fallback
  return null;
}

/**
 * Main extraction function - combines deterministic + LLM
 */
export async function extractGraphFromSession(input: {
  task: string;
  events: SessionEvent[];
  findings?: string[];
  resolution?: string;
  sessionId?: string;
  agentId?: string;
  userId?: string;
}): Promise<GraphExtractionResult> {
  const inv = buildInvestigation(input);
  const hasResolution = Boolean(inv.resolution);
  
  // Combine all text for extraction
  const allText = [
    inv.task,
    ...inv.findings,
    inv.resolution || "",
    `files: ${inv.filesTouched.join(", ")}`
  ].filter(Boolean).join(" \n ");
  
  // Try LLM extraction first
  const llmResult = await extractWithLLM(allText, inv.task);
  if (llmResult) {
    // Add scope info to facts
    return {
      ...llmResult,
      facts: llmResult.facts.map(f => ({
        ...f,
        session_id: input.sessionId,
        agent_id: input.agentId,
        user_id: input.userId,
        memory_tier: "archival" as const,
      }))
    };
  }
  
  // Fallback: deterministic extraction
  const entities = extractEntitiesDeterministic(allText);
  const relationships = extractRelationshipsDeterministic(allText, entities);
  
  // Create facts using existing logic
  const entity = entityFromFiles(inv.filesTouched);
  const category = categoryFor(inv.task, hasResolution);
  const parts = [inv.task.trim(), inv.filesTouched.length > 0 ? `files: ${inv.filesTouched.join(", ")}` : ""];
  if (inv.resolution) parts.push(`resolution: ${inv.resolution}`);
  if (inv.findings.length > 0) parts.push(`findings: ${inv.findings.join("; ")}`);
  const content = parts.filter(Boolean).join(" — ");
  const confidence = hasResolution ? 0.8 : 0.55;
  
  const fact: DistilledFact = {
    entity,
    category,
    content,
    confidence,
    importance: localImportance(entity, content, confidence, 1),
    occurrences: 1,
    session_id: input.sessionId,
    agent_id: input.agentId,
    user_id: input.userId,
    memory_tier: "archival",
    entity_ids: [],  // Will be populated after entity upsert
  };
  
  return { facts: [fact], entities, relationships };
}

/**
 * Synchronous version for backward compatibility
 */
export function distillSession(input: {
  task: string;
  events: SessionEvent[];
  findings?: string[];
  resolution?: string;
}): DistilledFact[] {
  const inv = buildInvestigation(input);
  return extractFacts(inv);
}

// Re-export existing functions for backward compatibility
export { entityFromFiles, categoryFor, localImportance, buildInvestigation };
export type { Investigation, SessionEvent };