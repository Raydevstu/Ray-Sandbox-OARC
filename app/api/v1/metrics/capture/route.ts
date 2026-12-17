import { NextResponse } from 'next/server';
import { authenticateRequest, authorize } from '@/lib/runtime/auth';
import { parseRuntimeConfig } from '@/lib/runtime/config';
import { getCaptureStatus } from '@/lib/runtime/capture-status';
import { getPgPool, ensureSchema } from '@/lib/server/pg-client';
import { runtimeMetrics } from '@/lib/runtime/live-metrics';

export async function GET(request: Request) {
  try {
    const principal = await authenticateRequest(request, parseRuntimeConfig(process.env));
    
    // Get query params for scope
    const url = new URL(request.url);
    const bankId = url.searchParams.get('bankId') ?? principal.bankId ?? 'default';
    const projectId = url.searchParams.get('projectId') ?? principal.projectId;
    const tenantId = principal.tenantId ?? 'sandbox-tenant';
    
    authorize(principal, 'metrics:read', { tenantId, bankId, projectId } as any);
    
    // Process-local capture status
    const localStatus = getCaptureStatus();
    
    // Get durable metrics from PostgreSQL
    const pool = getPgPool();
    let durableMetrics: any = {
      eventsPersisted: 0,
      eventsByPlatform: {},
      eventsBySession: {},
      avgEventsPerSession: 0,
      redactionRate: 0,
      lastEventAt: null,
    };
    
    if (pool) {
      try {
        await ensureSchema();
        
        // Total events persisted (from project_events or conversation events)
        const eventsResult = await pool.query(`
          SELECT COUNT(*) as total, platform, COUNT(DISTINCT conversation_id) as sessions
          FROM project_events
          WHERE tenant_id = $1 AND bank_id = $2 ${projectId ? 'AND project_id = $3' : ''}
        `, projectId ? [tenantId, bankId, projectId] : [tenantId, bankId]);
        
        if (eventsResult.rows.length > 0) {
          durableMetrics.eventsPersisted = parseInt(eventsResult.rows[0].total ?? '0');
          durableMetrics.avgEventsPerSession = eventsResult.rows[0].sessions > 0 
            ? Math.round(durableMetrics.eventsPersisted / parseInt(eventsResult.rows[0].sessions)) 
            : 0;
        }
        
        // Events by platform
        const platformResult = await pool.query(`
          SELECT platform, COUNT(*) as count
          FROM project_events
          WHERE tenant_id = $1 AND bank_id = $2 ${projectId ? 'AND project_id = $3' : ''}
          GROUP BY platform
        `, projectId ? [tenantId, bankId, projectId] : [tenantId, bankId]);
        
        durableMetrics.eventsByPlatform = Object.fromEntries(
          platformResult.rows.map(r => [r.platform, parseInt(r.count)])
        );
        
        // Events by session (last 10)
        const sessionResult = await pool.query(`
          SELECT conversation_id, COUNT(*) as count, MAX(occurred_at) as last_activity
          FROM project_events
          WHERE tenant_id = $1 AND bank_id = $2 ${projectId ? 'AND project_id = $3' : ''}
          GROUP BY conversation_id
          ORDER BY last_activity DESC
          LIMIT 10
        `, projectId ? [tenantId, bankId, projectId] : [tenantId, bankId]);
        
        durableMetrics.eventsBySession = Object.fromEntries(
          sessionResult.rows.map(r => [r.conversation_id, { count: parseInt(r.count), last_activity: r.last_activity }])
        );
        
        // Redaction rate from facts with redaction evidence
        const redactionResult = await pool.query(`
          SELECT 
            COUNT(*) FILTER (WHERE e.provenance LIKE '%"skipped"%') as redacted,
            COUNT(*) as total
          FROM evidence e
          WHERE e.tenant_id = $1 AND e.bank_id = $2 ${projectId ? 'AND e.project_id = $3' : ''}
        `, projectId ? [tenantId, bankId, projectId] : [tenantId, bankId]);
        
        if (redactionResult.rows.length > 0 && parseInt(redactionResult.rows[0].total) > 0) {
          durableMetrics.redactionRate = Math.round(
            (parseInt(redactionResult.rows[0].redacted) / parseInt(redactionResult.rows[0].total)) * 100
          );
        }
        
        // Last event timestamp
        const lastEventResult = await pool.query(`
          SELECT MAX(occurred_at) as last_event
          FROM project_events
          WHERE tenant_id = $1 AND bank_id = $2 ${projectId ? 'AND project_id = $3' : ''}
        `, projectId ? [tenantId, bankId, projectId] : [tenantId, bankId]);
        
        if (lastEventResult.rows[0]?.last_event) {
          durableMetrics.lastEventAt = lastEventResult.rows[0].last_event;
        }
      } catch (dbError) {
        console.warn('Failed to fetch durable capture metrics:', dbError);
      }
    }
    
    // Runtime metrics
    const runtime = runtimeMetrics.snapshot();
    
    return NextResponse.json({
      ok: true,
      data: {
        scope: { tenantId, bankId, projectId },
        generatedAt: new Date().toISOString(),
        local: {
          state: localStatus.state,
          received: localStatus.received,
          normalized: localStatus.normalized,
          persisted: localStatus.persisted,
          queued: localStatus.queued,
          processed: localStatus.processed,
          failed: localStatus.failed,
          skippedRedaction: localStatus.skippedRedaction,
          lastEventAt: localStatus.lastEventAt,
          lastMessageId: localStatus.lastMessageId,
          successRate: localStatus.received > 0 
            ? Math.round(((localStatus.received - localStatus.failed) / localStatus.received) * 100)
            : 100,
        },
        durable: durableMetrics,
        runtime: {
          operations: runtime.operations,
          successes: runtime.successes,
          failures: runtime.failures,
          latency: runtime.latency,
          queue: runtime.queue,
        },
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'capture metrics request failed';
    const status = message.includes('credential') || message.includes('authentication') ? 401 : 
                   message.includes('scope') || message.includes('permission') ? 403 : 400;
    return NextResponse.json({ ok: false, error: message }, { status });
  }
}