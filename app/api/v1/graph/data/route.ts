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
    
    // Graph-specific filters
    const entityTypes = url.searchParams.get('entityTypes')?.split(',').filter(Boolean) ?? [];
    const relationTypes = url.searchParams.get('relationTypes')?.split(',').filter(Boolean) ?? [];
    const limit = Math.max(1, Math.min(parseInt(url.searchParams.get('limit') ?? '200'), 500));
    const validAt = url.searchParams.get('validAt') ? new Date(url.searchParams.get('validAt')!) : new Date();
    const minConfidence = parseFloat(url.searchParams.get('minConfidence') ?? '0');
    const layout = url.searchParams.get('layout') ?? 'cose';
    
    // Performance optimization parameters
    const cursor = url.searchParams.get('cursor'); // For cursor-based pagination
    const lightweight = url.searchParams.get('lightweight') === 'true'; // Minimal response
    const includeEdges = url.searchParams.get('includeEdges') !== 'false';
    const minImportance = parseFloat(url.searchParams.get('minImportance') ?? '0');
    
    authorize(principal, 'graph:read', { tenantId, bankId, projectId } as any);
    
    const pool = getPgPool();
    let graphData: any = {
      nodes: [],
      edges: [],
      metadata: {
        totalNodes: 0,
        totalEdges: 0,
        layout,
        generatedAt: new Date().toISOString(),
        cursor: null,
        hasMore: false,
      },
    };
    
    if (pool) {
      try {
        await ensureSchema();
        
        // Build entity query with filters
        let entitySql = `
          SELECT e.id, e.name, e.type, e.description, e.confidence, e.importance, 
                 e.occurrence_count, e.created_at, e.updated_at,
                 COUNT(DISTINCT f.id) as fact_count
          FROM kg_entities e
          LEFT JOIN facts f ON f.tenant_id = e.tenant_id AND f.bank_id = e.bank_id AND f.project_id = e.project_id 
            AND e.id = ANY(f.entity_ids)
            AND NOT EXISTS (SELECT 1 FROM deleted_facts d WHERE d.tenant_id = f.tenant_id AND d.bank_id = f.bank_id AND d.fact_id = f.id)
          WHERE e.tenant_id = $1 AND e.bank_id = $2 AND e.project_id = $3
            AND e.confidence >= $4
            AND e.importance >= $5
        `;
        const entityParams: any[] = [tenantId, bankId, projectId ?? 'default', minConfidence, minImportance];
        let paramIdx = 6;
        
        if (entityTypes.length > 0) {
          entitySql += ` AND e.type = ANY($${paramIdx++})`;
          entityParams.push(entityTypes);
        }
        
        // Cursor-based pagination
        if (cursor) {
          entitySql += ` AND e.id > $${paramIdx++}`;
          entityParams.push(cursor);
        }
        
        entitySql += ` GROUP BY e.id ORDER BY e.importance DESC, e.occurrence_count DESC LIMIT $${paramIdx++}`;
        entityParams.push(limit + 1); // Fetch one extra to detect hasMore
        
        const entitiesResult = await pool.query(entitySql, entityParams);
        
        // Check if there are more results
        const hasMore = entitiesResult.rows.length > limit;
        const nodesToReturn = hasMore ? entitiesResult.rows.slice(0, limit) : entitiesResult.rows;
        const nextCursor = hasMore ? nodesToReturn[nodesToReturn.length - 1].id : null;
        
        // Build node map for edge filtering
        const entityIds = nodesToReturn.map(r => r.id);
        const entityIdSet = new Set(entityIds);
        
        // Build edges query (only if includeEdges is true and we have entities)
        let edgesResult = { rows: [] };
        if (includeEdges && entityIds.length > 0) {
          let edgeSql = `
            SELECT r.id, r.source_entity_id, r.target_entity_id, r.relation_type, 
                   r.valid_at, r.invalid_at, r.confidence, r.metadata, r.source_session_id,
                   se.name as source_name, se.type as source_type,
                   te.name as target_name, te.type as target_type
            FROM kg_relationships r
            JOIN kg_entities se ON se.id = r.source_entity_id
            JOIN kg_entities te ON te.id = r.target_entity_id
            WHERE r.tenant_id = $1 AND r.bank_id = $2 AND r.project_id = $3
              AND r.valid_at <= $4
              AND (r.invalid_at IS NULL OR r.invalid_at > $4)
              AND r.source_entity_id = ANY($5)
              AND r.target_entity_id = ANY($5)
              AND r.confidence >= $6
          `;
          const edgeParams = [tenantId, bankId, projectId ?? 'default', validAt.toISOString(), entityIds, minConfidence];
          let edgeParamIdx = 7;
          
          if (relationTypes.length > 0) {
            edgeSql += ` AND r.relation_type = ANY($${edgeParamIdx++})`;
            edgeParams.push(relationTypes);
          }
          
          edgeSql += ` ORDER BY r.valid_at DESC LIMIT $${edgeParamIdx++}`;
          edgeParams.push(limit);
          
          edgesResult = await pool.query(edgeSql, edgeParams);
        }
        
        // Convert to React Flow format
        const nodes = nodesToReturn.map((row: any) => ({
          id: row.id,
          type: 'entity',
          position: { x: 0, y: 0 }, // Will be calculated by layout algorithm
          data: {
            label: row.name,
            type: row.type,
            description: lightweight ? undefined : row.description,
            confidence: parseFloat(row.confidence),
            importance: parseFloat(row.importance ?? '0'),
            occurrenceCount: parseInt(row.occurrence_count ?? '1'),
            factCount: lightweight ? 0 : parseInt(row.fact_count ?? '0'),
            createdAt: lightweight ? undefined : row.created_at,
            updatedAt: lightweight ? undefined : row.updated_at,
          },
          style: getNodeStyle(row.type, parseFloat(row.importance ?? '0')),
        }));
        
        const edges = edgesResult.rows.map((row: any) => ({
          id: row.id,
          source: row.source_entity_id,
          target: row.target_entity_id,
          type: 'relationship',
          label: row.relation_type,
          data: {
            relationType: row.relation_type,
            validAt: row.valid_at,
            invalidAt: row.invalid_at,
            confidence: parseFloat(row.confidence),
            metadata: row.metadata,
            sourceSessionId: row.source_session_id,
            sourceName: row.source_name,
            targetName: row.target_name,
          },
          style: getEdgeStyle(row.relation_type, parseFloat(row.confidence)),
          animated: row.relation_type === 'CAUSED_BY' || row.relation_type === 'FIXED_BY',
        }));
        
        graphData = {
          nodes,
          edges,
          metadata: {
            totalNodes: nodes.length,
            totalEdges: edges.length,
            layout,
            generatedAt: new Date().toISOString(),
            cursor: nextCursor,
            hasMore,
            filters: { entityTypes, relationTypes, minConfidence, minImportance, validAt: validAt.toISOString(), lightweight, includeEdges },
          },
        };
        
      } catch (dbError) {
        console.warn('Failed to fetch graph data:', dbError);
      }
    }
    
    return NextResponse.json({
      ok: true,
      data: graphData,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'graph data request failed';
    const status = message.includes('credential') || message.includes('authentication') ? 401 : 
                   message.includes('scope') || message.includes('permission') ? 403 : 400;
    return NextResponse.json({ ok: false, error: message }, { status });
  }
}

function getNodeStyle(type: string, importance: number) {
  const typeColors: Record<string, string> = {
    'Person': '#8B5CF6',      // purple
    'Project': '#3B82F6',     // blue
    'Concept': '#10B981',     // green
    'Bug': '#EF4444',         // red
    'Feature': '#F59E0B',     // amber
    'File': '#6B7280',        // gray
    'Tool': '#EC4899',        // pink
    'Decision': '#8B5CF6',    // purple
    'Error': '#EF4444',       // red
    'Preference': '#06B6D4',  // cyan
    'Other': '#9CA3AF',       // gray
  };
  
  const color = typeColors[type] || typeColors['Other'];
  const size = Math.max(20, Math.min(60, 20 + importance / 2));
  
  return {
    backgroundColor: color,
    borderColor: '#1F2937',
    borderWidth: 2,
    color: '#FFFFFF',
    fontSize: Math.max(10, Math.min(14, 10 + importance / 10)),
    width: size,
    height: size,
    borderRadius: type === 'Person' ? '50%' : '8px',
  };
}

function getEdgeStyle(relationType: string, confidence: number) {
  const typeStyles: Record<string, { color: string; lineStyle: string; width: number }> = {
    'RELATES_TO': { color: '#9CA3AF', lineStyle: 'solid', width: 1 },
    'DEPENDS_ON': { color: '#3B82F6', lineStyle: 'solid', width: 2 },
    'CAUSED_BY': { color: '#EF4444', lineStyle: 'solid', width: 3 },
    'FIXED_BY': { color: '#10B981', lineStyle: 'solid', width: 3 },
    'MENTIONED_IN': { color: '#6B7280', lineStyle: 'dashed', width: 1 },
    'SUPERSEDES': { color: '#F59E0B', lineStyle: 'dotted', width: 2 },
    'CONTRADICTS': { color: '#EF4444', lineStyle: 'dotted', width: 2 },
    'PREFERRED_OVER': { color: '#8B5CF6', lineStyle: 'dashed', width: 2 },
    'PART_OF': { color: '#06B6D4', lineStyle: 'solid', width: 2 },
    'USES': { color: '#EC4899', lineStyle: 'dashed', width: 1 },
  };
  
  const style = typeStyles[relationType] || typeStyles['RELATES_TO'];
  const opacity = Math.max(0.3, Math.min(1, confidence));
  
  return {
    stroke: style.color,
    strokeWidth: style.width,
    strokeDasharray: style.lineStyle === 'dashed' ? '5,5' : style.lineStyle === 'dotted' ? '2,4' : 'none',
    opacity,
  };
}