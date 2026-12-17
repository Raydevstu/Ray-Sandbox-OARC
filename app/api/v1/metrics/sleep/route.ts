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
    const limit = Math.max(1, Math.min(parseInt(url.searchParams.get('limit') ?? '50'), 200));
    
    authorize(principal, 'metrics:read', { tenantId, bankId, projectId } as any);
    
    const pool = getPgPool();
    type SleepJobs = { total: number; running: number; completed: number; failed: number; pending: number };
    type SleepMetrics = {
      jobs: SleepJobs;
      byType: Record<string, { total: number; completed: number; failed: number; running: number; avgDurationSec: number }>;
      recentJobs: Array<{ id: string; jobType: string; status: string; inputParams: any; outputSummary: any; errorMessage: string | null; startedAt: string; completedAt: string | null; durationSec: number }>;
      consolidationStats: { factsConsolidated: number; contradictionsResolved: number; promotions: number; demotions: number; lastRun: string | null };
      nextScheduled: string | null;
    };
    
    let sleepMetrics: SleepMetrics = {
      jobs: { total: 0, running: 0, completed: 0, failed: 0, pending: 0 },
      byType: {},
      recentJobs: [],
      consolidationStats: { factsConsolidated: 0, contradictionsResolved: 0, promotions: 0, demotions: 0, lastRun: null },
      nextScheduled: null,
    };
    
    if (pool) {
      try {
        await ensureSchema();
        
        // Sleep jobs summary
        const summaryResult = await pool.query(`
          SELECT status, COUNT(*) as count
          FROM sleep_jobs
          WHERE tenant_id = $1 AND bank_id = $2 ${projectId ? 'AND project_id = $3' : ''}
          GROUP BY status
        `, projectId ? [tenantId, bankId, projectId] : [tenantId, bankId]);
        
        summaryResult.rows.forEach(r => {
          if (sleepMetrics.jobs.hasOwnProperty(r.status)) {
            sleepMetrics.jobs[r.status] = parseInt(r.count);
          }
        });
        sleepMetrics.jobs.total = Object.values(sleepMetrics.jobs).reduce((a: number, b: number) => a + b, 0);
        
        // By job type
        const typeResult = await pool.query(`
          SELECT job_type, status, COUNT(*) as count,
                 AVG(EXTRACT(EPOCH FROM (completed_at - started_at))) as avg_duration_sec
          FROM sleep_jobs
          WHERE tenant_id = $1 AND bank_id = $2 ${projectId ? 'AND project_id = $3' : ''}
          GROUP BY job_type, status
          ORDER BY job_type, status
        `, projectId ? [tenantId, bankId, projectId] : [tenantId, bankId]);
        
        typeResult.rows.forEach(r => {
          if (!sleepMetrics.byType[r.job_type]) {
            sleepMetrics.byType[r.job_type] = { total: 0, completed: 0, failed: 0, running: 0, avgDurationSec: 0 };
          }
          sleepMetrics.byType[r.job_type][r.status] = parseInt(r.count);
          sleepMetrics.byType[r.job_type].total += parseInt(r.count);
          if (r.avg_duration_sec) {
            sleepMetrics.byType[r.job_type].avgDurationSec = Math.round(parseFloat(r.avg_duration_sec));
          }
        });
        
        // Recent jobs
        const recentResult = await pool.query(`
          SELECT id, job_type, status, input_params, output_summary, error_message,
                 started_at, completed_at,
                 EXTRACT(EPOCH FROM (COALESCE(completed_at, NOW()) - started_at)) as duration_sec
          FROM sleep_jobs
          WHERE tenant_id = $1 AND bank_id = $2 ${projectId ? 'AND project_id = $3' : ''}
          ORDER BY started_at DESC
          LIMIT $${projectId ? 4 : 3}
        `, projectId ? [tenantId, bankId, projectId, limit] : [tenantId, bankId, limit]);
        
        sleepMetrics.recentJobs = recentResult.rows.map(r => ({
          id: r.id,
          jobType: r.job_type,
          status: r.status,
          inputParams: r.input_params,
          outputSummary: r.output_summary,
          errorMessage: r.error_message,
          startedAt: r.started_at,
          completedAt: r.completed_at,
          durationSec: Math.round(parseFloat(r.duration_sec ?? '0')),
        }));
        
        // Consolidation stats from completed consolidation jobs
        const consolidationResult = await pool.query(`
          SELECT output_summary, completed_at
          FROM sleep_jobs
          WHERE tenant_id = $1 AND bank_id = $2 ${projectId ? 'AND project_id = $3' : ''}
            AND job_type = 'consolidation' AND status = 'completed'
          ORDER BY completed_at DESC
          LIMIT 10
        `, projectId ? [tenantId, bankId, projectId] : [tenantId, bankId]);
        
        let totalConsolidated = 0;
        let totalContradictions = 0;
        let totalPromotions = 0;
        let totalDemotions = 0;
        
        consolidationResult.rows.forEach(r => {
          if (r.output_summary) {
            const summary = typeof r.output_summary === 'string' ? JSON.parse(r.output_summary) : r.output_summary;
            totalConsolidated += summary.factsConsolidated ?? summary.observations_created ?? 0;
            totalContradictions += summary.contradictionsResolved ?? 0;
            totalPromotions += summary.promotions ?? 0;
            totalDemotions += summary.demotions ?? 0;
          }
        });
        
        sleepMetrics.consolidationStats = {
          factsConsolidated: totalConsolidated,
          contradictionsResolved: totalContradictions,
          promotions: totalPromotions,
          demotions: totalDemotions,
          lastRun: consolidationResult.rows[0]?.completed_at ?? null,
        };
        
        // Next scheduled (earliest pending job)
        const nextResult = await pool.query(`
          SELECT job_type, started_at
          FROM sleep_jobs
          WHERE tenant_id = $1 AND bank_id = $2 ${projectId ? 'AND project_id = $3' : ''}
            AND status IN ('pending', 'running')
          ORDER BY started_at ASC
          LIMIT 1
        `, projectId ? [tenantId, bankId, projectId] : [tenantId, bankId]);
        
        if (nextResult.rows.length > 0) {
          sleepMetrics.nextScheduled = {
            jobType: nextResult.rows[0].job_type,
            scheduledAt: nextResult.rows[0].started_at,
          };
        }
        
      } catch (dbError) {
        console.warn('Failed to fetch sleep metrics:', dbError);
      }
    }
    
    return NextResponse.json({
      ok: true,
      data: {
        scope: { tenantId, bankId, projectId },
        generatedAt: new Date().toISOString(),
        sleep: sleepMetrics,
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'sleep metrics request failed';
    const status = message.includes('credential') || message.includes('authentication') ? 401 : 
                   message.includes('scope') || message.includes('permission') ? 403 : 400;
    return NextResponse.json({ ok: false, error: message }, { status });
  }
}