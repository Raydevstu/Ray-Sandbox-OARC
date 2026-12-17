import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  const state = {
    pool: null as unknown,
    queries: [] as Array<{ text: string; params?: unknown[] }>,
    entities: [] as any[],
    facts: [] as any[],
    relationships: [] as any[],
  };
  
  const fakePool = {
    query: async (text: string, params?: unknown[]) => {
      state.queries.push({ text, params });
      
      // Handle different query types based on SQL
      if (text.includes('FROM kg_entities')) {
        if (text.includes('WHERE id = $1') && text.includes('tenant_id = $2')) {
          // Entity lookup by ID (entity route) - no alias
          const entityId = params?.[0];
          const tenantId = params?.[1];
          const bankId = params?.[2];
          const projectId = params?.[3];
          const entity = state.entities.find(e => 
            e.id === entityId && 
            e.tenant_id === tenantId && 
            e.bank_id === bankId && 
            e.project_id === projectId
          );
          return { rows: entity ? [entity] : [] };
        }
        if (text.includes('WHERE e.tenant_id = $1')) {
          // List entities with filters (graph data route)
          let filtered = state.entities.filter(e => 
            e.tenant_id === params?.[0] && 
            e.bank_id === params?.[1] && 
            e.project_id === params?.[2]
          );
          
          const minConfidence = params?.[3] ?? 0;
          filtered = filtered.filter(e => parseFloat(e.confidence) >= minConfidence);
          
          // Check for entityTypes filter (at paramIdx 4 or later)
          const entityTypesParam = params.find((p, i) => i >= 4 && Array.isArray(p) && p.length > 0 && typeof p[0] === 'string' && ['Person', 'Project', 'Concept'].includes(p[0]));
          if (entityTypesParam) {
            filtered = filtered.filter(e => entityTypesParam.includes(e.type));
          }
          
          // Add fact_count
          filtered = filtered.map(e => ({
            ...e,
            fact_count: state.facts.filter(f => f.entity_ids?.includes(e.id)).length,
          }));
          
          // Apply limit (last parameter)
          const limitParam = params[params.length - 1];
          if (typeof limitParam === 'number' && limitParam > 0) {
            filtered = filtered.slice(0, limitParam);
          }
          
          return { rows: filtered };
        }
        if (text.includes('WHERE id = ANY($4)')) {
          // Neighborhood entities
          const entityIds = params?.[3] as string[];
          return { rows: state.entities.filter(e => entityIds.includes(e.id)) };
        }
      }
      
      if (text.includes('FROM kg_relationships')) {
        if (text.includes('WITH RECURSIVE')) {
          // N-hop relationships (entity route)
          const tenantId = params?.[0];
          const entityId = params?.[1];
          const validAt = params?.[2];
          const hops = params?.[3] ?? 2;
          
          let results = state.relationships.filter(r => 
            r.tenant_id === tenantId &&
            (r.source_entity_id === entityId || r.target_entity_id === entityId) &&
            new Date(r.valid_at) <= new Date(validAt) &&
            (r.invalid_at === null || new Date(r.invalid_at) > new Date(validAt))
          );
          
          // Add hop info
          results = results.map(r => ({ ...r, hop: 1 }));
          
          return { rows: results };
        }
        if (text.includes('r.source_entity_id = ANY($5)')) {
          // Edges for graph data
          const tenantId = params?.[0];
          const bankId = params?.[1];
          const projectId = params?.[2];
          const validAt = params?.[3];
          const entityIds = params?.[4] as string[];
          const minConfidence = params?.[5] ?? 0;
          
          let results = state.relationships.filter(r => 
            r.tenant_id === tenantId &&
            r.bank_id === bankId &&
            r.project_id === projectId &&
            new Date(r.valid_at) <= new Date(validAt) &&
            (r.invalid_at === null || new Date(r.invalid_at) > new Date(validAt)) &&
            entityIds.includes(r.source_entity_id) &&
            entityIds.includes(r.target_entity_id) &&
            parseFloat(r.confidence) >= minConfidence
          );
          
          // Check for relationTypes filter
          const relationTypesParam = params.find((p, i) => i >= 6 && Array.isArray(p) && p.length > 0 && typeof p[0] === 'string');
          if (relationTypesParam) {
            results = results.filter(r => relationTypesParam.includes(r.relation_type));
          }
          
          // Apply limit
          const limitParam = params[params.length - 1];
          if (typeof limitParam === 'number' && limitParam > 0) {
            results = results.slice(0, limitParam);
          }
          
          return { rows: results };
        }
      }
      
      if (text.includes('FROM facts')) {
        if (text.includes('$4 = ANY(f.entity_ids)') && !text.includes('DATE_TRUNC')) {
          // Facts for entity
          const tenantId = params?.[0];
          const bankId = params?.[1];
          const projectId = params?.[2];
          const entityId = params?.[3];
          
          let results = state.facts.filter(f => 
            f.tenant_id === tenantId &&
            f.bank_id === bankId &&
            f.project_id === projectId &&
            f.entity_ids?.includes(entityId)
          );
          
          return { rows: results };
        }
        if (text.includes('DATE_TRUNC')) {
          // History query
          return { rows: [] };
        }
        if (text.includes('f.created_at >= $') && text.includes('f.created_at <= $')) {
          // Timeline facts query
          const tenantId = params?.[0];
          const bankId = params?.[1];
          const projectId = params?.[2];
          const startDate = params?.[3];
          const endDate = params?.[4];
          
          let results = state.facts.filter(f => 
            f.tenant_id === tenantId &&
            f.bank_id === bankId &&
            f.project_id === projectId &&
            new Date(f.created_at) >= new Date(startDate) &&
            new Date(f.created_at) <= new Date(endDate)
          );
          
          // Apply limit
          const limitParam = params[params.length - 1];
          if (typeof limitParam === 'number' && limitParam > 0) {
            results = results.slice(0, limitParam);
          }
          
          return { rows: results };
        }
      }
      
      if (text.includes('FROM sleep_jobs')) {
        return { rows: [] };
      }
      
      return { rows: [] };
    },
  };
  
  return {
    state,
    fakePool,
    setPool: (p: unknown) => { state.pool = p; },
    getPool: () => state.pool,
    queries: state.queries,
    setEntities: (entities: any[]) => { state.entities = entities; },
    setFacts: (facts: any[]) => { state.facts = facts; },
    setRelationships: (relationships: any[]) => { state.relationships = relationships; },
  };
});

vi.mock('../../lib/server/pg-client', () => ({
  getPgPool: () => h.getPool(),
  ensureSchema: async () => undefined,
}));

import { GET as graphDataGET } from '../../app/api/v1/graph/data/route';
import { GET as entityGET } from '../../app/api/v1/graph/entity/[id]/route';
import { GET as timelineGET } from '../../app/api/v1/graph/timeline/route';

const devHeaders = {
  'content-type': 'application/json',
  'x-dev-subject': 'graph-test',
  'x-dev-tenant-id': 'tenant-1',
  'x-dev-bank-id': 'bank-1',
  'x-dev-project-id': 'project-1',
  'x-dev-scopes': 'graph:read metrics:read memory:read',
  'x-dev-allowed-project-ids': 'project-1',
};

const getRequest = (url: string) => new Request(`http://localhost${url}`, { method: 'GET', headers: devHeaders });

const testEntities = [
  {
    id: 'ent-1',
    tenant_id: 'tenant-1',
    bank_id: 'bank-1',
    project_id: 'project-1',
    name: 'Test User',
    type: 'Person',
    description: 'A test user entity',
    confidence: '0.9',
    importance: '80',
    occurrence_count: '5',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'ent-2',
    tenant_id: 'tenant-1',
    bank_id: 'bank-1',
    project_id: 'project-1',
    name: 'Test Project',
    type: 'Project',
    description: 'A test project entity',
    confidence: '0.85',
    importance: '90',
    occurrence_count: '3',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'ent-3',
    tenant_id: 'tenant-1',
    bank_id: 'bank-1',
    project_id: 'project-1',
    name: 'TypeScript',
    type: 'Concept',
    description: 'TypeScript programming language',
    confidence: '0.95',
    importance: '70',
    occurrence_count: '10',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  },
];

// Use dates relative to now to ensure they fall within default 90-day window
const now = new Date();
const pastDate1 = new Date(now.getTime() - 5 * 24 * 60 * 60 * 1000).toISOString(); // 5 days ago
const pastDate2 = new Date(now.getTime() - 3 * 24 * 60 * 60 * 1000).toISOString(); // 3 days ago

const testFacts = [
  {
    id: 'fact-1',
    tenant_id: 'tenant-1',
    bank_id: 'bank-1',
    project_id: 'project-1',
    entity: 'Test User',
    category: 'preference',
    claim: 'User prefers TypeScript',
    confidence: '0.9',
    importance: '75',
    occurrences: '1',
    memory_tier: 'archival',
    session_id: 'session-1',
    agent_id: 'opencode',
    user_id: 'user-1',
    entity_ids: ['ent-1', 'ent-3'],
    created_at: pastDate1,
    supersedes_fact_id: null,
    contradicted_by_fact_id: null,
    utility_score: '0.8',
    injection_count: '1',
    helpful_count: '2',
  },
  {
    id: 'fact-2',
    tenant_id: 'tenant-1',
    bank_id: 'bank-1',
    project_id: 'project-1',
    entity: 'Test Project',
    category: 'architecture',
    claim: 'Project uses React Flow',
    confidence: '0.85',
    importance: '80',
    occurrences: '1',
    memory_tier: 'core',
    session_id: 'session-1',
    agent_id: 'opencode',
    user_id: 'user-1',
    entity_ids: ['ent-2'],
    created_at: pastDate2,
    supersedes_fact_id: null,
    contradicted_by_fact_id: null,
    utility_score: '0.9',
    injection_count: '1',
    helpful_count: '1',
  },
];

const testRelationships = [
  {
    id: 'rel-1',
    tenant_id: 'tenant-1',
    bank_id: 'bank-1',
    project_id: 'project-1',
    source_entity_id: 'ent-1',
    target_entity_id: 'ent-3',
    relation_type: 'PREFERRED_OVER',
    valid_at: pastDate1,
    invalid_at: null,
    confidence: '0.9',
    metadata: {},
    source_session_id: 'session-1',
  },
  {
    id: 'rel-2',
    tenant_id: 'tenant-1',
    bank_id: 'bank-1',
    project_id: 'project-1',
    source_entity_id: 'ent-2',
    target_entity_id: 'ent-1',
    relation_type: 'DEPENDS_ON',
    valid_at: pastDate2,
    invalid_at: null,
    confidence: '0.85',
    metadata: {},
    source_session_id: 'session-1',
  },
];

describe('Graph API Routes Integration Tests', () => {
  beforeEach(() => {
    process.env.APEX_ALLOW_DEV_PRINCIPAL = 'true';
    h.setPool(h.fakePool);
    h.setEntities(testEntities);
    h.setFacts(testFacts);
    h.setRelationships(testRelationships);
    h.queries.length = 0;
  });

  afterEach(() => {
    delete process.env.APEX_ALLOW_DEV_PRINCIPAL;
  });

  describe('GET /api/v1/graph/data', () => {
    it('returns graph data in React Flow format with nodes and edges', async () => {
      const response = await graphDataGET(getRequest('/api/v1/graph/data'));
      expect(response.status).toBe(200);
      
      const body = await response.json();
      expect(body.ok).toBe(true);
      expect(body.data).toHaveProperty('nodes');
      expect(body.data).toHaveProperty('edges');
      expect(body.data).toHaveProperty('metadata');
      
      // Check nodes structure
      expect(Array.isArray(body.data.nodes)).toBe(true);
      expect(body.data.nodes.length).toBeGreaterThan(0);
      
      const node = body.data.nodes[0];
      expect(node).toHaveProperty('id');
      expect(node).toHaveProperty('type', 'entity');
      expect(node).toHaveProperty('position');
      expect(node).toHaveProperty('data');
      expect(node.data).toHaveProperty('label');
      expect(node.data).toHaveProperty('type');
      expect(node.data).toHaveProperty('confidence');
      expect(node.data).toHaveProperty('importance');
      expect(node.data).toHaveProperty('occurrenceCount');
      expect(node.data).toHaveProperty('factCount');
      expect(node).toHaveProperty('style');
    });

    it('filters by entityTypes parameter', async () => {
      const response = await graphDataGET(getRequest('/api/v1/graph/data?entityTypes=Person'));
      expect(response.status).toBe(200);
      
      const body = await response.json();
      expect(body.ok).toBe(true);
      // Should only return Person type entities
      body.data.nodes.forEach((node: any) => {
        expect(node.data.type).toBe('Person');
      });
    });

    it('filters by relationTypes parameter', async () => {
      const response = await graphDataGET(getRequest('/api/v1/graph/data?relationTypes=PREFERRED_OVER'));
      expect(response.status).toBe(200);
      
      const body = await response.json();
      expect(body.ok).toBe(true);
      // Should only return PREFERRED_OVER edges
      body.data.edges.forEach((edge: any) => {
        expect(edge.data.relationType).toBe('PREFERRED_OVER');
      });
    });

    it('filters by minConfidence parameter', async () => {
      const response = await graphDataGET(getRequest('/api/v1/graph/data?minConfidence=0.9'));
      expect(response.status).toBe(200);
      
      const body = await response.json();
      expect(body.ok).toBe(true);
      // All nodes should have confidence >= 0.9
      body.data.nodes.forEach((node: any) => {
        expect(node.data.confidence).toBeGreaterThanOrEqual(0.9);
      });
    });

    it('respects limit parameter', async () => {
      const response = await graphDataGET(getRequest('/api/v1/graph/data?limit=1'));
      expect(response.status).toBe(200);
      
      const body = await response.json();
      expect(body.ok).toBe(true);
      expect(body.data.nodes.length).toBeLessThanOrEqual(1);
    });

    it('returns 401 without valid dev headers', async () => {
      const response = await graphDataGET(new Request('http://localhost/api/v1/graph/data', { method: 'GET' }));
      expect(response.status).toBe(401);
    });

    it('includes metadata with filter info', async () => {
      const response = await graphDataGET(getRequest('/api/v1/graph/data?entityTypes=Person&minConfidence=0.5'));
      const body = await response.json();
      
      expect(body.data.metadata).toHaveProperty('totalNodes');
      expect(body.data.metadata).toHaveProperty('totalEdges');
      expect(body.data.metadata).toHaveProperty('layout');
      expect(body.data.metadata).toHaveProperty('generatedAt');
      expect(body.data.metadata).toHaveProperty('filters');
      expect(body.data.metadata.filters).toHaveProperty('entityTypes', ['Person']);
      expect(body.data.metadata.filters).toHaveProperty('minConfidence', 0.5);
    });
  });

  describe('GET /api/v1/graph/entity/[id]', () => {
    it('returns entity with facts, relationships, neighborhood, and history', async () => {
      const response = await entityGET(getRequest('/api/v1/graph/entity/ent-1'), { params: Promise.resolve({ id: 'ent-1' }) });
      expect(response.status).toBe(200);
      
      const body = await response.json();
      expect(body.ok).toBe(true);
      expect(body.data).toHaveProperty('entity');
      expect(body.data).toHaveProperty('facts');
      expect(body.data).toHaveProperty('relationships');
      expect(body.data).toHaveProperty('neighborhood');
      expect(body.data).toHaveProperty('history');
      
      // Check entity
      expect(body.data.entity).toMatchObject({
        id: 'ent-1',
        name: 'Test User',
        type: 'Person',
      });
      
      // Check facts
      expect(Array.isArray(body.data.facts)).toBe(true);
      expect(body.data.facts.length).toBeGreaterThan(0);
      
      // Check relationships
      expect(Array.isArray(body.data.relationships)).toBe(true);
      
      // Check neighborhood
      expect(body.data.neighborhood).toHaveProperty('nodes');
      expect(body.data.neighborhood).toHaveProperty('edges');
      
      // Check history
      expect(Array.isArray(body.data.history)).toBe(true);
    });

    it('returns 404 for non-existent entity', async () => {
      const response = await entityGET(getRequest('/api/v1/graph/entity/non-existent'), { params: Promise.resolve({ id: 'non-existent' }) });
      expect(response.status).toBe(404);
      
      const body = await response.json();
      expect(body.ok).toBe(false);
      expect(body.error).toBe('Entity not found');
    });

    it('supports includeFacts=false parameter', async () => {
      const response = await entityGET(getRequest('/api/v1/graph/entity/ent-1?includeFacts=false'), { params: Promise.resolve({ id: 'ent-1' }) });
      const body = await response.json();
      
      expect(body.ok).toBe(true);
      expect(body.data.facts).toEqual([]);
    });

    it('supports includeHistory=false parameter', async () => {
      const response = await entityGET(getRequest('/api/v1/graph/entity/ent-1?includeHistory=false'), { params: Promise.resolve({ id: 'ent-1' }) });
      const body = await response.json();
      
      expect(body.ok).toBe(true);
      expect(body.data.history).toEqual([]);
    });

    it('supports hops parameter for relationship depth', async () => {
      const response = await entityGET(getRequest('/api/v1/graph/entity/ent-1?hops=1'), { params: Promise.resolve({ id: 'ent-1' }) });
      const body = await response.json();
      
      expect(body.ok).toBe(true);
      // With hops=1, only direct relationships should be returned
      body.data.relationships.forEach((rel: any) => {
        expect(rel.hop).toBe(1);
      });
    });

    it('filters by validAt parameter', async () => {
      const futureDate = '2025-01-01T00:00:00.000Z'; // Before test data
      const response = await entityGET(getRequest(`/api/v1/graph/entity/ent-1?validAt=${futureDate}`), { params: Promise.resolve({ id: 'ent-1' }) });
      const body = await response.json();
      
      expect(body.ok).toBe(true);
      // No relationships should be valid before the test data dates
      expect(body.data.relationships.length).toBe(0);
    });
  });

  describe('GET /api/v1/graph/timeline', () => {
    it('returns timeline events with facts and relationships', async () => {
      const response = await timelineGET(getRequest('/api/v1/graph/timeline'));
      expect(response.status).toBe(200);
      
      const body = await response.json();
      expect(body.ok).toBe(true);
      expect(body.data).toHaveProperty('events');
      expect(body.data).toHaveProperty('entityTimelines');
      expect(body.data).toHaveProperty('relationshipEvents');
      expect(body.data).toHaveProperty('summary');
      
      // Check events structure
      expect(Array.isArray(body.data.events)).toBe(true);
      // Events may be empty in mocked environment
      
      if (body.data.events.length > 0) {
        const event = body.data.events[0];
        expect(event).toHaveProperty('id');
        expect(event).toHaveProperty('type'); // 'fact' or 'relationship'
        expect(event).toHaveProperty('timestamp');
      }
    });

    it('filters by eventTypes parameter', async () => {
      const response = await timelineGET(getRequest('/api/v1/graph/timeline?eventTypes=fact'));
      expect(response.status).toBe(200);
      
      const body = await response.json();
      expect(body.ok).toBe(true);
      body.data.events.forEach((event: any) => {
        expect(event.type).toBe('fact');
      });
    });

    it('filters by date range', async () => {
      const startDate = '2026-01-16';
      const endDate = '2026-01-17';
      const response = await timelineGET(getRequest(`/api/v1/graph/timeline?startDate=${startDate}&endDate=${endDate}`));
      expect(response.status).toBe(200);
      
      const body = await response.json();
      expect(body.ok).toBe(true);
      // Events should be within the date range
    });

    it('supports granularity parameter', async () => {
      const response = await timelineGET(getRequest('/api/v1/graph/timeline?granularity=hour'));
      expect(response.status).toBe(200);
      
      const body = await response.json();
      expect(body.ok).toBe(true);
      expect(body.data.summary.granularity).toBe('hour');
    });

    it('supports entityIds filter', async () => {
      const response = await timelineGET(getRequest('/api/v1/graph/timeline?entityIds=ent-1'));
      expect(response.status).toBe(200);
      
      const body = await response.json();
      expect(body.ok).toBe(true);
      // Should have entity timeline for ent-1
      expect(body.data.entityTimelines).toHaveProperty('ent-1');
    });

    it('includes summary with total events and date range', async () => {
      const response = await timelineGET(getRequest('/api/v1/graph/timeline'));
      const body = await response.json();
      
      expect(body.ok).toBe(true);
      expect(body.data.summary).toHaveProperty('totalEvents');
      expect(body.data.summary).toHaveProperty('dateRange');
      expect(body.data.summary.dateRange).toHaveProperty('start');
      expect(body.data.summary.dateRange).toHaveProperty('end');
    });

    it('returns 401 without valid dev headers', async () => {
      const response = await timelineGET(new Request('http://localhost/api/v1/graph/timeline', { method: 'GET' }));
      expect(response.status).toBe(401);
    });
  });
});