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
    const limit = Math.max(1, Math.min(parseInt(url.searchParams.get('limit') ?? '20'), 100));
    
    authorize(principal, 'metrics:read', { tenantId, bankId, projectId } as any);
    
    const pool = getPgPool();
    let sessionsMetrics: any = {
      activeSessions: 0,
      totalSessions: 0,
      sessions: [],
      activityTimeline: [],
      byAgent: {},
      byUser: {},
    };
    
    if (pool) {
      try {
        await ensureSchema();
        
        // Sessions from the sessions table
        const sessionsResult = await pool.query(`
          SELECT s.session_id, s.cwd, s.project_name, s.last_activity_at, s.message_count, s.created_at,
                 COUNT(DISTINCT f.session_id) as fact_count,
                 COUNT(DISTINCT f.user_id) as unique_users,
                 COUNT(DISTINCT f.agent_id) as unique_agents
          FROM sessions s
          LEFT JOIN facts f ON f.tenant_id = s.tenant_id AND f.bank_id = s.bank_id AND f.session_id = s.session_id
          WHERE s.tenant_id = $1 AND s.bank_id = $2 ${projectId ? 'AND s.project_id = $3' : ''}
          GROUP BY s.session_id, s.cwd, s.project_name, s.last_activity_at, s.message_count, s.created_at
          ORDER BY s.last_activity_at DESC
          LIMIT $${projectId ? 4 : 3}
        `, projectId ? [tenantId, bankId, projectId, limit] : [tenantId, bankId, limit]);
        
        sessionsMetrics.sessions = sessionsResult.rows.map(r => ({
          sessionId: r.session_id,
          cwd: r.cwd,
          projectName: r.project_name,
          lastActivityAt: r.last_activity_at,
          messageCount: parseInt(r.message_count ?? '0'),
          createdAt: r.created_at,
          factCount: parseInt(r.fact_count ?? '0'),
          uniqueUsers: parseInt(r.unique_users ?? '0'),
          uniqueAgents: parseInt(r.unique_agents ?? '0'),
          isActive: r.last_activity_at ? (Date.now() - new Date(r.last_activity_at).getTime()) < 30 * 60 * 1000 : false,
        }));
        
        sessionsMetrics.totalSessions = sessionsResult.rows.length;
        sessionsMetrics.activeSessions = sessionsMetrics.sessions.filter((s: any) => s.isActive).length;
        
        // Activity timeline (last 24 hours, hourly buckets)
        const timelineResult = await pool.query(`
          SELECT 
            DATE_TRUNC('hour', occurred_at) as hour,
            COUNT(*) as events,
            COUNT(DISTINCT conversation_id) as sessions
          FROM project_events
          WHERE tenant_id = $1 AND bank_id = $2 ${projectId ? 'AND project_id = $3' : ''}
            AND occurred_at > NOW() - INTERVAL '24 hours'
          GROUP BY DATE_TRUNC('hour', occurred_at)
          ORDER BY hour DESC
        `, projectId ? [tenantId, bankId, projectId] : [tenantId, bankId]);
        
        sessionsMetrics.activityTimeline = timelineResult.rows.map(r => ({
          hour: r.hour,
          events: parseInt(r.events),
          sessions: parseInt(r.sessions),
        }));
        
        // By agent
        const agentResult = await pool.query(`
          SELECT f.agent_id, COUNT(DISTINCT f.session_id) as sessions, COUNT(*) as facts
          FROM facts f
          WHERE f.tenant_id = $1 AND f.bank_id = $2 ${projectId ? 'AND f.project_id = $3' : ''}
            AND f.agent_id IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM deleted_facts d WHERE d.tenant_id = f.tenant_id AND d.bank_id = f.bank_id AND d.fact_id = f.id)
          GROUP BY f.agent_id
          ORDER BY facts DESC
        `, projectId ? [tenantId, bankId, projectId] : [tenantId, bankId]);
        
        sessionsMetrics.byAgent = Object.fromEntries(
          agentResult.rows.map(r => [r.agent_id, { 
            sessions: parseInt(r.sessions), 
            facts: parseInt(r.facts) 
          }])
        );
        
        // By user
        const userResult = await pool.query(`
          SELECT f.user_id, COUNT(DISTINCT f.session_id) as sessions, COUNT(*) as facts
          FROM facts f
          WHERE f.tenant_id = $1 AND f.bank_id = $2 ${projectId ? 'AND f.project_id = $3' : ''}
            AND f.user_id IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM deleted_facts d WHERE d.tenant_id = f.tenant_id AND d.bank_id = f.bank_id AND d.fact_id = f.id)
          GROUP BY f.user_id
          ORDER BY facts DESC
        `, projectId ? [tenantId, bankId, projectId] : [tenantId, bankId]);
        
        sessionsMetrics.byUser = Object.fromEntries(
          userResult.rows.map(r => [r.user_id, { 
            sessions: parseInt(r.sessions), 
            facts: parseInt(r.facts) 
          }])
        );
        
      } catch (dbError) {
        console.warn('Failed to fetch sessions metrics:', dbError);
      }
    }
    
    return NextResponse.json({
      ok: true,
      data: {
        scope: { tenantId, bankId, projectId },
        generatedAt: new Date().toISOString(),
        sessions: sessionsMetrics,
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'sessions metrics request failed';
    const status = message.includes('credential') || message.includes('authentication') ? 401 : 
                   message.includes('scope') || message.includes('permission') ? 403 : 400;
    return NextResponse.json({ ok: false, error: message }, { status });
  }
}