import { NextResponse } from 'next/server';
import { authenticateRequest, authorize } from '@/lib/runtime/auth';
import { parseRuntimeConfig } from '@/lib/runtime/config';
import { getPgPool, ensureSchema } from '@/lib/server/pg-client';

export async function GET(request: Request) {
  try {
    const principal = await authenticateRequest(request, parseRuntimeConfig(process.env));
    
    const url = new URL(request.url);
    const bankId = url.searchParams.get('bankId') ?? principal.bankId ?? 'default';
    const projectId = url.searchParams.get('projectId') ?? principal.projectId;
    const tenantId = principal.tenantId ?? 'sandbox-tenant';
    const entityId = url.searchParams.get('entityId');
    const entityIds = url.searchParams.get('entityIds')?.split(',').filter(Boolean) ?? [];
    const startDate = url.searchParams.get('startDate') ? new Date(url.searchParams.get('startDate')!) : new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
    const endDate = url.searchParams.get('endDate') ? new Date(url.searchParams.get('endDate')!) : new Date();
    const granularity = url.searchParams.get('granularity') ?? 'day'; // hour, day, week, month
    const limit = Math.max(1, Math.min(parseInt(url.searchParams.get('limit') ?? '100'), 500));
    
    authorize(principal, 'graph:read', { tenantId, bankId, projectId } as any);
    
    const pool = getPgPool();
    let timelineData: any = {
      events: [],
      entityTimelines: {},
      relationshipEvents: [],
      summary: {
        totalEvents: 0,
        dateRange: { start: startDate.toISOString(), end: endDate.toISOString() },
        granularity,
      },
    };
    
    if (pool) {
      try {
        await ensureSchema();
        
        // Build entity filter
        let entityFilter = '';
        const entityParams: any[] = [];
        let paramIdx = 1;
        
        if (entityId) {
          entityFilter = `AND $${paramIdx++} = ANY(f.entity_ids)`;
          entityParams.push(entityId);
        } else if (entityIds.length > 0) {
          entityFilter = `AND f.entity_ids && $${paramIdx++}`;
          entityParams.push(entityIds);
        }
        
        // Facts timeline
        const factsSql = `
          SELECT 
            f.id, f.entity, f.category, f.claim, f.confidence, f.importance, f.memory_tier,
            f.session_id, f.agent_id, f.user_id, f.created_at,
            f.supersedes_fact_id, f.contradicted_by_fact_id, f.utility_score
          FROM facts f
          WHERE f.tenant_id = $${paramIdx++} AND f.bank_id = $${paramIdx++} ${projectId ? `AND f.project_id = $${paramIdx++}` : ''}
            AND f.created_at >= $${paramIdx++} AND f.created_at <= $${paramIdx++}
            ${entityFilter}
            AND NOT EXISTS (SELECT 1 FROM deleted_facts d WHERE d.tenant_id = f.tenant_id AND d.bank_id = f.bank_id AND d.fact_id = f.id)
          ORDER BY f.created_at DESC
          LIMIT $${paramIdx++}
        `;
        
        const factsParams = [
          tenantId, bankId, 
          ...(projectId ? [projectId] : []),
          startDate.toISOString(), endDate.toISOString(),
          ...entityParams,
          limit,
        ];
        
        const factsResult = await pool.query(factsSql, factsParams);
        
        // Relationship events timeline
        const relsSql = `
          SELECT 
            r.id, r.relation_type, r.valid_at, r.invalid_at, r.confidence, r.metadata,
            se.id as source_id, se.name as source_name, se.type as source_type,
            te.id as target_id, te.name as target_name, te.type as target_type,
            r.source_session_id, r.source_fact_ids
          FROM kg_relationships r
          JOIN kg_entities se ON se.id = r.source_entity_id
          JOIN kg_entities te ON te.id = r.target_entity_id
          WHERE r.tenant_id = $1 AND r.bank_id = $2 ${projectId ? 'AND r.project_id = $3' : ''}
            AND r.valid_at >= $${projectId ? 4 : 3} AND r.valid_at <= $${projectId ? 5 : 4}
            ${entityId ? `AND ($${projectId ? 6 : 5} = ANY(se.id, te.id))` : ''}
          ORDER BY r.valid_at DESC
          LIMIT $${projectId ? 6 : 5}
        `;
        
        const relsParams = [
          tenantId, bankId,
          ...(projectId ? [projectId] : []),
          startDate.toISOString(), endDate.toISOString(),
          ...(entityId ? [entityId] : []),
          limit,
        ];
        
        const relsResult = await pool.query(relsSql, relsParams);
        
        // Format facts as timeline events
        const factEvents = factsResult.rows.map((row: any) => ({
          id: `fact-${row.id}`,
          type: 'fact',
          timestamp: row.created_at,
          entity: row.entity,
          category: row.category,
          claim: row.claim,
          confidence: parseFloat(row.confidence),
          importance: parseFloat(row.importance ?? '0'),
          memoryTier: row.memory_tier,
          sessionId: row.session_id,
          agentId: row.agent_id,
          userId: row.user_id,
          supersedesFactId: row.supersedes_fact_id,
          contradictedByFactId: row.contradicted_by_fact_id,
          utilityScore: row.utility_score ? parseFloat(row.utility_score) : null,
        }));
        
        // Format relationships as timeline events
        const relEvents = relsResult.rows.map((row: any) => ({
          id: `rel-${row.id}`,
          type: 'relationship',
          timestamp: row.valid_at,
          relationType: row.relation_type,
          validAt: row.valid_at,
          invalidAt: row.invalid_at,
          confidence: parseFloat(row.confidence),
          metadata: row.metadata,
          sourceSessionId: row.source_session_id,
          sourceFactIds: row.source_fact_ids,
          source: { id: row.source_id, name: row.source_name, type: row.source_type },
          target: { id: row.target_id, name: row.target_name, type: row.target_type },
        }));
        
        // Combine and sort all events
        const allEvents = [...factEvents, ...relEvents].sort(
          (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
        );
        
        timelineData.events = allEvents.slice(0, limit);
        
        // Build per-entity timelines if multiple entities requested
        if (entityIds.length > 0 || entityId) {
          const targetEntityIds = entityId ? [entityId] : entityIds;
          
          for (const eid of targetEntityIds) {
            // Filter facts for this entity
            const entityFactEvents = factEvents.filter(e => 
              e.id.startsWith('fact-') && e.entity === eid
            );
            
            // For timeline we need to group by time granularity
            const timelinePoints = groupByGranularity(entityFactEvents, granularity);
            
            timelineData.entityTimelines[eid] = {
              entityId: eid,
              points: timelinePoints,
              totalFacts: entityFactEvents.length,
              totalRelationships: relEvents.filter(e => e.source.id === eid || e.target.id === eid).length,
            };
          }
        }
        
        timelineData.relationshipEvents = relEvents;
        timelineData.summary.totalEvents = allEvents.length;
        
      } catch (dbError) {
        console.warn('Failed to fetch timeline data:', dbError);
      }
    }
    
    return NextResponse.json({
      ok: true,
      data: timelineData,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'timeline request failed';
    const status = message.includes('credential') || message.includes('authentication') ? 401 : 
                   message.includes('scope') || message.includes('permission') ? 403 : 400;
    return NextResponse.json({ ok: false, error: message }, { status });
  }
}

function groupByGranularity(events: any[], granularity: string) {
  const groups = new Map<string, any[]>();
  
  for (const event of events) {
    const date = new Date(event.timestamp);
    let key: string;
    
    switch (granularity) {
      case 'hour':
        key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}T${String(date.getHours()).padStart(2, '0')}:00`;
        break;
      case 'day':
        key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
        break;
      case 'week':
        const weekStart = new Date(date);
        weekStart.setDate(date.getDate() - date.getDay());
        key = `${weekStart.getFullYear()}-W${String(Math.ceil(weekStart.getDate() / 7)).padStart(2, '0')}`;
        break;
      case 'month':
        key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
        break;
      default:
        key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    }
    
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(event);
  }
  
  return Array.from(groups.entries())
    .map(([period, events]) => ({
      period,
      count: events.length,
      facts: events.filter(e => e.type === 'fact').length,
      relationships: events.filter(e => e.type === 'relationship').length,
      avgConfidence: events.filter(e => e.type === 'fact').reduce((sum, e) => sum + (e.confidence || 0), 0) / Math.max(1, events.filter(e => e.type === 'fact').length),
      events: events.slice(0, 5), // Top 5 events per period
    }))
    .sort((a, b) => b.period.localeCompare(a.period));
}