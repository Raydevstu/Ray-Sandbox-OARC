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
    
    authorize(principal, 'metrics:read', { tenantId, bankId, projectId } as any);
    
    const pool = getPgPool();
    let graphMetrics: any = {
      entities: { total: 0, byType: {}, avgConfidence: 0, avgImportance: 0 },
      relationships: { total: 0, byType: {}, avgConfidence: 0, temporalCoverage: { validAt: null, invalidAt: null } },
      graph: { density: 0, avgDegree: 0, connectedComponents: 0, largestComponentSize: 0 },
      topEntities: [],
      recentRelationships: [],
    };
    
    if (pool) {
      try {
        await ensureSchema();
        
        // Total entities
        const entitiesTotal = await pool.query(`
          SELECT COUNT(*) as total, AVG(confidence) as avg_conf, AVG(importance) as avg_imp
          FROM kg_entities
          WHERE tenant_id = $1 AND bank_id = $2 AND project_id = $3
        `, [tenantId, bankId, projectId ?? 'default']);
        
        if (entitiesTotal.rows.length > 0) {
          graphMetrics.entities.total = parseInt(entitiesTotal.rows[0].total ?? '0');
          graphMetrics.entities.avgConfidence = Math.round(parseFloat(entitiesTotal.rows[0].avg_conf ?? '0') * 100) / 100;
          graphMetrics.entities.avgImportance = Math.round(parseFloat(entitiesTotal.rows[0].avg_imp ?? '0'));
        }
        
        // Entities by type
        const entitiesByType = await pool.query(`
          SELECT type, COUNT(*) as count, AVG(confidence) as avg_conf
          FROM kg_entities
          WHERE tenant_id = $1 AND bank_id = $2 AND project_id = $3
          GROUP BY type
          ORDER BY count DESC
        `, [tenantId, bankId, projectId ?? 'default']);
        
        graphMetrics.entities.byType = Object.fromEntries(
          entitiesByType.rows.map(r => [r.type, { 
            count: parseInt(r.count), 
            avgConfidence: Math.round(parseFloat(r.avg_conf ?? '0') * 100) / 100 
          }])
        );
        
        // Top entities by degree (relationship count)
        const topEntities = await pool.query(`
          SELECT e.id, e.name, e.type, e.confidence, e.importance, e.occurrence_count,
                 (SELECT COUNT(*) FROM kg_relationships r 
                  WHERE r.tenant_id = e.tenant_id AND r.bank_id = e.bank_id AND r.project_id = e.project_id
                    AND (r.source_entity_id = e.id OR r.target_entity_id = e.id)) as degree
          FROM kg_entities e
          WHERE e.tenant_id = $1 AND e.bank_id = $2 AND e.project_id = $3
          ORDER BY degree DESC, e.occurrence_count DESC
          LIMIT 20
        `, [tenantId, bankId, projectId ?? 'default']);
        
        graphMetrics.topEntities = topEntities.rows.map(r => ({
          id: r.id,
          name: r.name,
          type: r.type,
          confidence: Math.round(parseFloat(r.confidence) * 100) / 100,
          importance: Math.round(parseFloat(r.importance ?? '0')),
          occurrenceCount: parseInt(r.occurrence_count ?? '1'),
          degree: parseInt(r.degree ?? '0'),
        }));
        
        // Total relationships
        const relsTotal = await pool.query(`
          SELECT COUNT(*) as total, AVG(confidence) as avg_conf,
                 MIN(valid_at) as min_valid_at, MAX(valid_at) as max_valid_at
          FROM kg_relationships
          WHERE tenant_id = $1 AND bank_id = $2 AND project_id = $3
        `, [tenantId, bankId, projectId ?? 'default']);
        
        if (relsTotal.rows.length > 0) {
          graphMetrics.relationships.total = parseInt(relsTotal.rows[0].total ?? '0');
          graphMetrics.relationships.avgConfidence = Math.round(parseFloat(relsTotal.rows[0].avg_conf ?? '0') * 100) / 100;
          graphMetrics.relationships.temporalCoverage.validAt = relsTotal.rows[0].min_valid_at;
        }
        
        // Relationships by type
        const relsByType = await pool.query(`
          SELECT relation_type, COUNT(*) as count, AVG(confidence) as avg_conf
          FROM kg_relationships
          WHERE tenant_id = $1 AND bank_id = $2 AND project_id = $3
          GROUP BY relation_type
          ORDER BY count DESC
        `, [tenantId, bankId, projectId ?? 'default']);
        
        graphMetrics.relationships.byType = Object.fromEntries(
          relsByType.rows.map(r => [r.relation_type, { 
            count: parseInt(r.count), 
            avgConfidence: Math.round(parseFloat(r.avg_conf ?? '0') * 100) / 100 
          }])
        );
        
        // Recent relationships
        const recentRels = await pool.query(`
          SELECT r.id, r.relation_type, r.valid_at, r.confidence, 
                 se.name as source_name, se.type as source_type,
                 te.name as target_name, te.type as target_type
          FROM kg_relationships r
          JOIN kg_entities se ON se.id = r.source_entity_id
          JOIN kg_entities te ON te.id = r.target_entity_id
          WHERE r.tenant_id = $1 AND r.bank_id = $2 AND r.project_id = $3
          ORDER BY r.valid_at DESC
          LIMIT 20
        `, [tenantId, bankId, projectId ?? 'default']);
        
        graphMetrics.recentRelationships = recentRels.rows.map(r => ({
          id: r.id,
          relationType: r.relation_type,
          validAt: r.valid_at,
          confidence: Math.round(parseFloat(r.confidence) * 100) / 100,
          source: { name: r.source_name, type: r.source_type },
          target: { name: r.target_name, type: r.target_type },
        }));
        
        // Graph density and connectivity metrics
        if (graphMetrics.entities.total > 1 && graphMetrics.relationships.total > 0) {
          // Density = 2 * E / (V * (V - 1)) for undirected
          const maxEdges = graphMetrics.entities.total * (graphMetrics.entities.total - 1) / 2;
          graphMetrics.graph.density = Math.round((graphMetrics.relationships.total / maxEdges) * 10000) / 10000;
          
          // Average degree = 2 * E / V
          graphMetrics.graph.avgDegree = Math.round((2 * graphMetrics.relationships.total / graphMetrics.entities.total) * 100) / 100;
        }
        
      } catch (dbError) {
        console.warn('Failed to fetch graph metrics:', dbError);
      }
    }
    
    return NextResponse.json({
      ok: true,
      data: {
        scope: { tenantId, bankId, projectId },
        generatedAt: new Date().toISOString(),
        graph: graphMetrics,
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'graph metrics request failed';
    const status = message.includes('credential') || message.includes('authentication') ? 401 : 
                   message.includes('scope') || message.includes('permission') ? 403 : 400;
    return NextResponse.json({ ok: false, error: message }, { status });
  }
}