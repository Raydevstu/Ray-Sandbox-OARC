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
    let factsMetrics: any = {
      totalFacts: 0,
      byCategory: {},
      byTier: { core: 0, archival: 0, recall: 0 },
      byImportance: { low: 0, medium: 0, high: 0, critical: 0 },
      avgConfidence: 0,
      avgImportance: 0,
      avgUtilityScore: 0,
      totalInjections: 0,
      totalHelpful: 0,
      supersededCount: 0,
      contradictedCount: 0,
      topEntities: [],
      recentFacts: [],
    };
    
    if (pool) {
      try {
        await ensureSchema();
        
        // Total facts
        const totalResult = await pool.query(`
          SELECT COUNT(*) as total
          FROM facts f
          WHERE f.tenant_id = $1 AND f.bank_id = $2 ${projectId ? 'AND f.project_id = $3' : ''}
            AND NOT EXISTS (SELECT 1 FROM deleted_facts d WHERE d.tenant_id = f.tenant_id AND d.bank_id = f.bank_id AND d.fact_id = f.id)
        `, projectId ? [tenantId, bankId, projectId] : [tenantId, bankId]);
        
        factsMetrics.totalFacts = parseInt(totalResult.rows[0]?.total ?? '0');
        
        // By category
        const categoryResult = await pool.query(`
          SELECT f.category, COUNT(*) as count, AVG(f.confidence) as avg_conf, AVG(f.importance) as avg_imp
          FROM facts f
          WHERE f.tenant_id = $1 AND f.bank_id = $2 ${projectId ? 'AND f.project_id = $3' : ''}
            AND NOT EXISTS (SELECT 1 FROM deleted_facts d WHERE d.tenant_id = f.tenant_id AND d.bank_id = f.bank_id AND d.fact_id = f.id)
          GROUP BY f.category
          ORDER BY count DESC
        `, projectId ? [tenantId, bankId, projectId] : [tenantId, bankId]);
        
        factsMetrics.byCategory = Object.fromEntries(
          categoryResult.rows.map(r => [r.category, { 
            count: parseInt(r.count), 
            avgConfidence: Math.round(parseFloat(r.avg_conf) * 100) / 100,
            avgImportance: Math.round(parseFloat(r.avg_imp))
          }])
        );
        
        // By memory tier
        const tierResult = await pool.query(`
          SELECT f.memory_tier, COUNT(*) as count
          FROM facts f
          WHERE f.tenant_id = $1 AND f.bank_id = $2 ${projectId ? 'AND f.project_id = $3' : ''}
            AND NOT EXISTS (SELECT 1 FROM deleted_facts d WHERE d.tenant_id = f.tenant_id AND d.bank_id = f.bank_id AND d.fact_id = f.id)
          GROUP BY f.memory_tier
        `, projectId ? [tenantId, bankId, projectId] : [tenantId, bankId]);
        
        tierResult.rows.forEach(r => {
          if (r.memory_tier && factsMetrics.byTier.hasOwnProperty(r.memory_tier)) {
            factsMetrics.byTier[r.memory_tier] = parseInt(r.count);
          }
        });
        
        // By importance buckets
        const importanceResult = await pool.query(`
          SELECT 
            CASE 
              WHEN f.importance < 25 THEN 'low'
              WHEN f.importance < 50 THEN 'medium'
              WHEN f.importance < 75 THEN 'high'
              ELSE 'critical'
            END as importance_bucket,
            COUNT(*) as count
          FROM facts f
          WHERE f.tenant_id = $1 AND f.bank_id = $2 ${projectId ? 'AND f.project_id = $3' : ''}
            AND NOT EXISTS (SELECT 1 FROM deleted_facts d WHERE d.tenant_id = f.tenant_id AND d.bank_id = f.bank_id AND d.fact_id = f.id)
          GROUP BY importance_bucket
        `, projectId ? [tenantId, bankId, projectId] : [tenantId, bankId]);
        
        importanceResult.rows.forEach(r => {
          if (factsMetrics.byImportance.hasOwnProperty(r.importance_bucket)) {
            factsMetrics.byImportance[r.importance_bucket] = parseInt(r.count);
          }
        });
        
        // Average confidence, importance, utility score
        const avgResult = await pool.query(`
          SELECT 
            AVG(f.confidence) as avg_conf,
            AVG(f.importance) as avg_imp,
            AVG(f.utility_score) as avg_utility,
            SUM(f.injection_count) as total_injections,
            SUM(f.helpful_count) as total_helpful,
            COUNT(*) FILTER (WHERE f.supersedes_fact_id IS NOT NULL) as superseded,
            COUNT(*) FILTER (WHERE f.contradicted_by_fact_id IS NOT NULL) as contradicted
          FROM facts f
          WHERE f.tenant_id = $1 AND f.bank_id = $2 ${projectId ? 'AND f.project_id = $3' : ''}
            AND NOT EXISTS (SELECT 1 FROM deleted_facts d WHERE d.tenant_id = f.tenant_id AND d.bank_id = f.bank_id AND d.fact_id = f.id)
        `, projectId ? [tenantId, bankId, projectId] : [tenantId, bankId]);
        
        if (avgResult.rows.length > 0) {
          const row = avgResult.rows[0];
          factsMetrics.avgConfidence = Math.round(parseFloat(row.avg_conf ?? '0') * 100) / 100;
          factsMetrics.avgImportance = Math.round(parseFloat(row.avg_imp ?? '0'));
          factsMetrics.avgUtilityScore = Math.round(parseFloat(row.avg_utility ?? '0') * 100) / 100;
          factsMetrics.totalInjections = parseInt(row.total_injections ?? '0');
          factsMetrics.totalHelpful = parseInt(row.total_helpful ?? '0');
          factsMetrics.supersededCount = parseInt(row.superseded ?? '0');
          factsMetrics.contradictedCount = parseInt(row.contradicted ?? '0');
        }
        
        // Top entities by fact count
        const entitiesResult = await pool.query(`
          SELECT f.entity, COUNT(*) as count, AVG(f.importance) as avg_imp
          FROM facts f
          WHERE f.tenant_id = $1 AND f.bank_id = $2 ${projectId ? 'AND f.project_id = $3' : ''}
            AND NOT EXISTS (SELECT 1 FROM deleted_facts d WHERE d.tenant_id = f.tenant_id AND d.bank_id = f.bank_id AND d.fact_id = f.id)
          GROUP BY f.entity
          ORDER BY count DESC
          LIMIT 20
        `, projectId ? [tenantId, bankId, projectId] : [tenantId, bankId]);
        
        factsMetrics.topEntities = entitiesResult.rows.map(r => ({
          entity: r.entity,
          factCount: parseInt(r.count),
          avgImportance: Math.round(parseFloat(r.avg_imp)),
        }));
        
        // Recent facts (last 20)
        const recentResult = await pool.query(`
          SELECT f.id, f.entity, f.category, f.claim, f.confidence, f.importance, 
                 f.memory_tier, f.session_id, f.user_id, f.created_at,
                 f.utility_score, f.injection_count, f.helpful_count
          FROM facts f
          WHERE f.tenant_id = $1 AND f.bank_id = $2 ${projectId ? 'AND f.project_id = $3' : ''}
            AND NOT EXISTS (SELECT 1 FROM deleted_facts d WHERE d.tenant_id = f.tenant_id AND d.bank_id = f.bank_id AND d.fact_id = f.id)
          ORDER BY f.created_at DESC
          LIMIT 20
        `, projectId ? [tenantId, bankId, projectId] : [tenantId, bankId]);
        
        factsMetrics.recentFacts = recentResult.rows.map(r => ({
          id: r.id,
          entity: r.entity,
          category: r.category,
          claim: r.claim?.substring(0, 200),
          confidence: Math.round(parseFloat(r.confidence) * 100) / 100,
          importance: Math.round(parseFloat(r.importance ?? '0')),
          memoryTier: r.memory_tier,
          sessionId: r.session_id,
          userId: r.user_id,
          createdAt: r.created_at,
          utilityScore: r.utility_score ? Math.round(parseFloat(r.utility_score) * 100) / 100 : 0,
          injectionCount: parseInt(r.injection_count ?? '0'),
          helpfulCount: parseInt(r.helpful_count ?? '0'),
        }));
        
      } catch (dbError) {
        console.warn('Failed to fetch facts metrics:', dbError);
      }
    }
    
    return NextResponse.json({
      ok: true,
      data: {
        scope: { tenantId, bankId, projectId },
        generatedAt: new Date().toISOString(),
        facts: factsMetrics,
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'facts metrics request failed';
    const status = message.includes('credential') || message.includes('authentication') ? 401 : 
                   message.includes('scope') || message.includes('permission') ? 403 : 400;
    return NextResponse.json({ ok: false, error: message }, { status });
  }
}