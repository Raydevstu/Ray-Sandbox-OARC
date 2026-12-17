import { NextResponse } from 'next/server';
import { authenticateRequest, authorize } from '@/lib/runtime/auth';
import { parseRuntimeConfig } from '@/lib/runtime/config';
import { getPgPool, ensureSchema } from '@/lib/server/pg-client';
import { saveDecisionTrace } from '@/lib/server/pg-lifecycle';
import { recordTrace } from '@/lib/engine/decision-trace';
import { rankBankFacts } from '@/lib/server/recall-rank';

export async function POST(request: Request) {
  const requestId = request.headers.get('x-request-id') ?? crypto.randomUUID();
  try {
    const principal = await authenticateRequest(request, parseRuntimeConfig(process.env));
    const rawBody = await request.clone().json().catch(() => ({} as Record<string, unknown>));
    const body = (rawBody && typeof rawBody === 'object' ? rawBody : {}) as Record<string, unknown>;

    const pool = getPgPool();
    
    // Cross-session recall only requires tenant + userId
    const tenantId = String(body.tenantId ?? principal.tenantId ?? '');
    const bankId = String(body.bankId ?? principal.bankId ?? 'default');
    const userId = String(body.userId ?? '');
    
    if (!tenantId || !bankId || !userId) {
      return NextResponse.json({ 
        ok: false, 
        error: 'tenantId, bankId, and userId are required for cross-session recall' 
      }, { status: 400 });
    }
    
    authorize(principal, 'memory:read', { tenantId, bankId, userId } as any);
    
    const query = String(body?.query ?? '');
    const limit = typeof body?.limit === 'number' ? body.limit : (typeof body?.maxTokens === 'number' ? Math.floor(body.maxTokens / 100) : 20);
    const projectId = typeof body?.projectId === 'string' ? body.projectId : undefined;
    const agentId = typeof body?.agentId === 'string' ? body.agentId : undefined;
    const memoryTier = typeof body?.memoryTier === 'string' ? body.memoryTier : undefined;

    if (pool) {
      try {
        await ensureSchema();
        
        // Build dynamic WHERE clause for hierarchical scopes
        let whereClause = `WHERE f.tenant_id = $1 AND f.bank_id = $2 AND f.user_id = $3`;
        const params: any[] = [tenantId, bankId, userId];
        let paramIdx = 4;

        if (projectId) {
          whereClause += ` AND f.project_id = $${paramIdx++}`;
          params.push(projectId);
        }
        if (agentId) {
          whereClause += ` AND f.agent_id = $${paramIdx++}`;
          params.push(agentId);
        }
        if (memoryTier) {
          whereClause += ` AND f.memory_tier = $${paramIdx++}`;
          params.push(memoryTier);
        }
        // Note: NO session_id filter - this IS cross-session aggregation

        // Soft delete filter
        whereClause += ` AND NOT EXISTS (SELECT 1 FROM deleted_facts d WHERE d.tenant_id = f.tenant_id AND d.bank_id = f.bank_id AND d.fact_id = f.id)`;

        // Select with hierarchical scope columns
        const selectClause = `SELECT f.id, f.entity, f.category, f.claim AS content, f.confidence, f.importance, f.occurrences, 
                                    f.session_id, f.agent_id, f.user_id, f.memory_tier, f.entity_ids, f.created_at, f.project_id`;
        
        const sql = `${selectClause} FROM facts f ${whereClause} ORDER BY f.importance DESC LIMIT 200`;
        
        const { rows } = await pool.query(sql, params);
        
        const facts = rows.map((r) => ({
          id: r.id,
          entity: r.entity ?? "general",
          category: r.category ?? "workflow",
          content: r.content,
          confidence: Number(r.confidence),
          importance: Number(r.importance ?? 50),
          occurrences: Number(r.occurrences ?? 1),
          session_id: r.session_id,
          agent_id: r.agent_id,
          user_id: r.user_id,
          memory_tier: r.memory_tier,
          entity_ids: r.entity_ids,
          project_id: r.project_id,
          created_at: r.created_at,
        }));
        
        const ranked = rankBankFacts(query, facts, limit);
        
        try {
          const trace = recordTrace({
            query,
            task: `pg-recall:cross-session:${bankId}`,
            pack: { task: bankId, architectureFacts: ranked.map((f) => f.content), previousSolutions: [], relevantFiles: [], dependencies: [], risks: [], facts: ranked, tokensUsed: ranked.length * 25 },
            model: 'pg',
            tokens: ranked.length * 25,
          });
          await saveDecisionTrace(pool, tenantId, bankId, trace);
        } catch (traceError) {
          console.warn('decision trace write failed (recall unaffected):', traceError);
        }
        
        return NextResponse.json({ 
          ok: true, 
          data: { 
            facts: ranked, 
            traceId: `pg-cross-session-${Date.now()}`,
            scope: { userId, projectId, agentId, memoryTier, crossSession: true }
          } 
        });
      } catch (pgError) {
        console.warn('PostgreSQL unavailable:', pgError);
        return NextResponse.json({ ok: false, error: 'database unavailable' }, { status: 503 });
      }
    }

    return NextResponse.json({ ok: false, error: 'canonical store is not configured' }, { status: 503 });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'cross-session recall request failed';
    const status = message.includes('credential') || message.includes('authentication') ? 401 : message.includes('scope') || message.includes('permission') ? 403 : 400;
    return NextResponse.json({ ok: false, error: message }, { status });
  }
}