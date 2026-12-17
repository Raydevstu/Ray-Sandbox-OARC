import { NextResponse } from 'next/server';
import { authenticateRequest, authorize } from '@/lib/runtime/auth';
import { parseRuntimeConfig } from '@/lib/runtime/config';
import { getPgPool, ensureSchema } from '@/lib/server/pg-client';
import { runtimeMetrics } from '@/lib/runtime/live-metrics';
import { projectDashboardMetrics } from '@/lib/runtime/project-dashboard-metrics';

export async function GET(request: Request) {
  try {
    const principal = await authenticateRequest(request, parseRuntimeConfig(process.env));
    
    const url = new URL(request.url);
    const bankId = url.searchParams.get('bankId') ?? principal.bankId ?? 'default';
    const projectId = url.searchParams.get('projectId') ?? principal.projectId;
    const tenantId = principal.tenantId ?? 'sandbox-tenant';
    
    authorize(principal, 'metrics:read', { tenantId, bankId, projectId } as any);
    
    // Runtime metrics (process-local)
    const runtime = runtimeMetrics.snapshot();
    
    // Project-scoped dashboard metrics
    let projectMetrics: any = {
      operations: { retain: 0, recall: 0, mcp: 0 },
      successes: 0,
      failures: 0,
      latency: { p50Ms: 0, p95Ms: 0, measured: false },
      stages: {},
      queue: { queued: 0, active: 0, deadLettered: 0, measured: false },
      mcpTools: {},
      apps: {},
    };
    
    if (projectId) {
      projectMetrics = projectDashboardMetrics.snapshot({ tenantId, bankId, projectId });
    }
    
    // Durable recall metrics from PostgreSQL
    const pool = getPgPool();
    let durableMetrics: any = {
      totalRecalls: 0,
      avgLatencyMs: 0,
      hitRate: 0,
      avgFactsReturned: 0,
      avgTokensUsed: 0,
      byPolicy: { current: 0, historical: 0, 'all-evidence': 0 },
      byTier: { core: 0, archival: 0, recall: 0 },
      recentRecalls: [],
    };
    
    if (pool) {
      try {
        await ensureSchema();
        
        // Recall metrics from decision_traces
        const tracesResult = await pool.query(`
          SELECT 
            COUNT(*) as total,
            AVG(tokens) as avg_tokens,
            COUNT(*) FILTER (WHERE outcome IS NOT NULL) as with_outcome
          FROM decision_traces
          WHERE tenant_id = $1 AND bank_id = $2 ${projectId ? 'AND project_id = $3' : ''}
        `, projectId ? [tenantId, bankId, projectId] : [tenantId, bankId]);
        
        if (tracesResult.rows.length > 0) {
          durableMetrics.totalRecalls = parseInt(tracesResult.rows[0].total ?? '0');
          durableMetrics.avgTokensUsed = Math.round(parseFloat(tracesResult.rows[0].avg_tokens ?? '0'));
        }
        
        // Recent recalls with latency (from decision_traces items)
        const recentResult = await pool.query(`
          SELECT 
            task,
            tokens,
            model,
            outcome,
            created_at,
            items
          FROM decision_traces
          WHERE tenant_id = $1 AND bank_id = $2 ${projectId ? 'AND project_id = $3' : ''}
          ORDER BY created_at DESC
          LIMIT 20
        `, projectId ? [tenantId, bankId, projectId] : [tenantId, bankId]);
        
        durableMetrics.recentRecalls = recentResult.rows.map(row => ({
          task: row.task,
          tokens: row.tokens,
          model: row.model,
          outcome: row.outcome,
          createdAt: row.created_at,
          factsCount: row.items?.facts?.length ?? 0,
        }));
        
        // Calculate hit rate from recent recalls
        const withFacts = durableMetrics.recentRecalls.filter((r: any) => r.factsCount > 0).length;
        if (durableMetrics.recentRecalls.length > 0) {
          durableMetrics.hitRate = Math.round((withFacts / durableMetrics.recentRecalls.length) * 100);
        }
        
        // Average facts returned
        const totalFacts = durableMetrics.recentRecalls.reduce((sum: number, r: any) => sum + r.factsCount, 0);
        if (durableMetrics.recentRecalls.length > 0) {
          durableMetrics.avgFactsReturned = Math.round(totalFacts / durableMetrics.recentRecalls.length);
        }
        
      } catch (dbError) {
        console.warn('Failed to fetch durable recall metrics:', dbError);
      }
    }
    
    return NextResponse.json({
      ok: true,
      data: {
        scope: { tenantId, bankId, projectId },
        generatedAt: new Date().toISOString(),
        runtime: {
          operations: runtime.operations,
          successes: runtime.successes,
          failures: runtime.failures,
          latency: runtime.latency,
          queue: runtime.queue,
          mcpTools: runtime.mcpTools,
        },
        project: projectMetrics,
        durable: durableMetrics,
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'recall metrics request failed';
    const status = message.includes('credential') || message.includes('authentication') ? 401 : 
                   message.includes('scope') || message.includes('permission') ? 403 : 400;
    return NextResponse.json({ ok: false, error: message }, { status });
  }
}