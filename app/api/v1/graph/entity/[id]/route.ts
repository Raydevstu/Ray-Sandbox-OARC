import { NextResponse } from 'next/server';
import { authenticateRequest, authorize } from '@/lib/runtime/auth';
import { parseRuntimeConfig } from '@/lib/runtime/config';
import { getPgPool, ensureSchema } from '@/lib/server/pg-client';

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const principal = await authenticateRequest(request, parseRuntimeConfig(process.env));
    const { id: entityId } = await params;
    
    const url = new URL(request.url);
    const bankId = url.searchParams.get('bankId') ?? principal.bankId ?? 'default';
    const projectId = url.searchParams.get('projectId') ?? principal.projectId;
    const tenantId = principal.tenantId ?? 'sandbox-tenant';
    const hops = Math.max(1, Math.min(parseInt(url.searchParams.get('hops') ?? '2'), 3));
    const includeFacts = url.searchParams.get('includeFacts') !== 'false';
    const includeHistory = url.searchParams.get('includeHistory') !== 'false';
    const validAt = url.searchParams.get('validAt') ? new Date(url.searchParams.get('validAt')!) : new Date();
    
    authorize(principal, 'graph:read', { tenantId, bankId, projectId } as any);
    
    const pool = getPgPool();
    let entityData: any = {
      entity: null,
      facts: [],
      relationships: [],
      neighborhood: { nodes: [], edges: [] },
      history: [],
    };
    
    if (pool) {
      try {
        await ensureSchema();
        
        // Get entity
        const entityResult = await pool.query(
          `SELECT * FROM kg_entities WHERE id = $1 AND tenant_id = $2 AND bank_id = $3 AND project_id = $4`,
          [entityId, tenantId, bankId, projectId ?? 'default']
        );
        
        if (entityResult.rows.length === 0) {
          return NextResponse.json({ ok: false, error: 'Entity not found' }, { status: 404 });
        }
        
        const entity = entityResult.rows[0];
        entityData.entity = {
          id: entity.id,
          name: entity.name,
          type: entity.type,
          description: entity.description,
          confidence: parseFloat(entity.confidence),
          importance: parseFloat(entity.importance ?? '0'),
          occurrenceCount: parseInt(entity.occurrence_count ?? '1'),
          createdAt: entity.created_at,
          updatedAt: entity.updated_at,
        };
        
        // Get facts linked to this entity
        if (includeFacts) {
          const factsResult = await pool.query(
            `SELECT f.id, f.entity, f.category, f.claim, f.confidence, f.importance, f.occurrences,
                    f.memory_tier, f.session_id, f.agent_id, f.user_id, f.entity_ids, f.created_at,
                    f.supersedes_fact_id, f.contradicted_by_fact_id, f.utility_score, f.injection_count, f.helpful_count
             FROM facts f
             WHERE f.tenant_id = $1 AND f.bank_id = $2 AND f.project_id = $3 AND $4 = ANY(f.entity_ids)
               AND NOT EXISTS (SELECT 1 FROM deleted_facts d WHERE d.tenant_id = f.tenant_id AND d.bank_id = f.bank_id AND d.fact_id = f.id)
             ORDER BY f.importance DESC LIMIT 50`,
            [tenantId, bankId, projectId ?? 'default', entityId]
          );
          
          entityData.facts = factsResult.rows.map((row: any) => ({
            id: row.id,
            entity: row.entity,
            category: row.category,
            claim: row.claim,
            confidence: parseFloat(row.confidence),
            importance: parseFloat(row.importance ?? '0'),
            occurrences: parseInt(row.occurrences ?? '1'),
            memoryTier: row.memory_tier,
            sessionId: row.session_id,
            agentId: row.agent_id,
            userId: row.user_id,
            entityIds: row.entity_ids,
            createdAt: row.created_at,
            supersedesFactId: row.supersedes_fact_id,
            contradictedByFactId: row.contradicted_by_fact_id,
            utilityScore: row.utility_score ? parseFloat(row.utility_score) : null,
            injectionCount: parseInt(row.injection_count ?? '0'),
            helpfulCount: parseInt(row.helpful_count ?? '0'),
          }));
        }
        
        // Get relationships within N hops
        const relsResult = await pool.query(
          `WITH RECURSIVE rel_hops AS (
            SELECT r.*, 1 as hop
            FROM kg_relationships r
            WHERE r.tenant_id = $1 AND (r.source_entity_id = $2 OR r.target_entity_id = $2)
              AND r.valid_at <= $3
              AND (r.invalid_at IS NULL OR r.invalid_at > $3)
            UNION ALL
            SELECT r.*, rh.hop + 1
            FROM kg_relationships r
            JOIN rel_hops rh ON (r.source_entity_id = rh.target_entity_id OR r.target_entity_id = rh.source_entity_id)
            WHERE r.tenant_id = $1 AND rh.hop < $4
              AND r.valid_at <= $3
              AND (r.invalid_at IS NULL OR r.invalid_at > $3)
          )
          SELECT DISTINCT ON (r.id) r.*, se.name as source_name, se.type as source_type, te.name as target_name, te.type as target_type
          FROM rel_hops r
          JOIN kg_entities se ON se.id = r.source_entity_id
          JOIN kg_entities te ON te.id = r.target_entity_id
          WHERE r.tenant_id = $1
          ORDER BY r.id, r.hop`,
          [tenantId, entityId, validAt.toISOString(), hops]
        );
        
        entityData.relationships = relsResult.rows.map((row: any) => ({
          id: row.id,
          sourceEntityId: row.source_entity_id,
          targetEntityId: row.target_entity_id,
          relationType: row.relation_type,
          validAt: row.valid_at,
          invalidAt: row.invalid_at,
          confidence: parseFloat(row.confidence),
          metadata: row.metadata,
          sourceSessionId: row.source_session_id,
          hop: row.hop,
          source: { name: row.source_name, type: row.source_type, id: row.source_entity_id },
          target: { name: row.target_name, type: row.target_type, id: row.target_entity_id },
        }));
        
        // Build neighborhood graph (nodes + edges within 1 hop)
        const neighborEntityIds = new Set<string>([entityId]);
        for (const rel of entityData.relationships) {
          if (rel.hop === 1) {
            neighborEntityIds.add(rel.sourceEntityId);
            neighborEntityIds.add(rel.targetEntityId);
          }
        }
        
        if (neighborEntityIds.size > 1) {
          const neighborIds = Array.from(neighborEntityIds);
          const neighborEntitiesResult = await pool.query(
            `SELECT id, name, type, confidence, importance, occurrence_count
             FROM kg_entities
             WHERE tenant_id = $1 AND bank_id = $2 AND project_id = $3 AND id = ANY($4)`,
            [tenantId, bankId, projectId ?? 'default', neighborIds]
          );
          
          entityData.neighborhood.nodes = neighborEntitiesResult.rows.map((row: any) => ({
            id: row.id,
            name: row.name,
            type: row.type,
            confidence: parseFloat(row.confidence),
            importance: parseFloat(row.importance ?? '0'),
            occurrenceCount: parseInt(row.occurrence_count ?? '1'),
            isFocus: row.id === entityId,
          }));
          
          entityData.neighborhood.edges = entityData.relationships
            .filter((r: any) => r.hop === 1)
            .map((r: any) => ({
              id: r.id,
              source: r.sourceEntityId,
              target: r.targetEntityId,
              relationType: r.relationType,
              confidence: r.confidence,
            }));
        }
        
        // Get temporal history (facts over time)
        if (includeHistory && entityData.facts.length > 0) {
          const historyResult = await pool.query(
            `SELECT 
               DATE_TRUNC('day', f.created_at) as day,
               COUNT(*) as fact_count,
               AVG(f.confidence) as avg_confidence,
               AVG(f.importance) as avg_importance,
               COUNT(*) FILTER (WHERE f.memory_tier = 'core') as core_count,
               COUNT(*) FILTER (WHERE f.memory_tier = 'archival') as archival_count,
               COUNT(*) FILTER (WHERE f.memory_tier = 'recall') as recall_count
             FROM facts f
             WHERE f.tenant_id = $1 AND f.bank_id = $2 AND f.project_id = $3 AND $4 = ANY(f.entity_ids)
               AND NOT EXISTS (SELECT 1 FROM deleted_facts d WHERE d.tenant_id = f.tenant_id AND d.bank_id = f.bank_id AND d.fact_id = f.id)
             GROUP BY DATE_TRUNC('day', f.created_at)
             ORDER BY day DESC
             LIMIT 90`,
            [tenantId, bankId, projectId ?? 'default', entityId]
          );
          
          entityData.history = historyResult.rows.map((row: any) => ({
            date: row.day,
            factCount: parseInt(row.fact_count),
            avgConfidence: Math.round(parseFloat(row.avg_confidence ?? '0') * 100) / 100,
            avgImportance: Math.round(parseFloat(row.avg_importance ?? '0')),
            byTier: {
              core: parseInt(row.core_count ?? '0'),
              archival: parseInt(row.archival_count ?? '0'),
              recall: parseInt(row.recall_count ?? '0'),
            },
          }));
        }
        
      } catch (dbError) {
        console.warn('Failed to fetch entity data:', dbError);
      }
    }
    
    return NextResponse.json({
      ok: true,
      data: entityData,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'entity request failed';
    const status = message.includes('credential') || message.includes('authentication') ? 401 : 
                   message.includes('scope') || message.includes('permission') ? 403 : 400;
    return NextResponse.json({ ok: false, error: message }, { status });
  }
}