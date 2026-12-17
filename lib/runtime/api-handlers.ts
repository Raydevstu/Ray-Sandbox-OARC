import { NextResponse } from 'next/server';
import { z } from 'zod';
import { retainMemory } from './retention';
import { recallMemory } from './retrieval';
import { RetainRequest } from './retention/normalize';
import type { CanonicalRepository } from './repositories/interfaces';
import { classifyOperationalState } from './operational-state';
import type { RecallProfiler } from './recall-profiling';
import { measureRecallResponse } from './recall-response-metrics';
import { runtimeMetrics, type RuntimeOperation } from './live-metrics';
import { projectDashboardMetrics } from './project-dashboard-metrics';
import { advanceWorkflowRun } from './workflow-run-service';
import { apiFailure, apiSuccess } from './api-envelope';

const RetainSchema = z.object({ tenantId: z.string().min(1), bankId: z.string().min(1), projectId: z.string().min(1).optional(), workflowRunId: z.string().min(1).max(120).optional(), content: z.string().min(1), source: z.string().min(1), provenance: z.string().min(1), idempotencyKey: z.string().min(1), occurredAt: z.string().datetime().optional() }).strict();
const RecallSchema = z.object({ 
  tenantId: z.string().min(1), 
  bankId: z.string().min(1), 
  projectId: z.string().min(1).optional(), 
  workflowRunId: z.string().min(1).max(120).optional(), 
  query: z.string().min(1), 
  limit: z.number().int().positive().max(100).optional(), 
  policy: z.enum(['current', 'historical', 'all-evidence']).optional(), 
  tokenBudget: z.number().int().positive().max(10000).optional(), 
  projection: z.enum(['full', 'summary']).optional(),
  // Hierarchical scopes
  sessionId: z.string().optional(),
  agentId: z.string().optional(),
  userId: z.string().optional(),
  memoryTier: z.enum(['core', 'archival', 'recall']).optional(),
  crossSession: z.boolean().optional(),
}).strict();

const recordResponse = (operation: RuntimeOperation, startedAt: number, response: Response, scope?: { tenantId: string; bankId: string; projectId?: string }) => {
  const observation = { operation, durationMs: Math.round(performance.now() - startedAt), outcome: response.ok ? 'success' as const : 'failure' as const };
  runtimeMetrics.record(observation);
  if (scope?.projectId) projectDashboardMetrics.recordProjectOperation({ tenantId: scope.tenantId, bankId: scope.bankId, projectId: scope.projectId }, { ...observation, app: 'memory' });
  return response;
};

export const createRetainHandler = (repository: CanonicalRepository) => async (request: Request) => {
  const startedAt = performance.now();
  const requestId = request.headers.get('x-request-id') ?? crypto.randomUUID();
  let input: z.infer<typeof RetainSchema> | undefined;
  try { input = RetainSchema.parse(await request.json()); const result = await retainMemory(input as RetainRequest, repository); const workflow = input.projectId ? await advanceWorkflowRun(repository, input, { workflowRunId: input.workflowRunId, projectId: input.projectId, step: 'retain', eventId: result.event.id }) : undefined; return recordResponse('retain', startedAt, apiSuccess(requestId, { ...result, workflowRunId: input.workflowRunId, workflow }, { workflowRunId: input.workflowRunId, state: 'healthy' }, result.replayed ? 200 : 201), input); }
  catch (error) { const message = error instanceof z.ZodError ? 'invalid retain request' : error instanceof Error ? error.message : 'retain request failed'; const status = message.includes('scope') ? 403 : message.includes('idempotency') ? 409 : 400; return recordResponse('retain', startedAt, apiFailure(requestId, message, classifyOperationalState({ ok: false, status }), status, { retryable: false }), input); }
};

export const createRecallHandler = (repository: CanonicalRepository, profiler?: RecallProfiler) => async (request: Request) => {
  const startedAt = performance.now();
  const requestId = request.headers.get('x-request-id') ?? crypto.randomUUID();
  let input: z.infer<typeof RecallSchema> | undefined;
  try { input = RecallSchema.parse(await request.json()); const result = await recallMemory(input, repository); const projection = input.projection ?? 'full'; 
    // Include hierarchical scope in response
    const scopeInfo = {
      sessionId: input.sessionId,
      agentId: input.agentId,
      userId: input.userId,
      memoryTier: input.memoryTier,
      crossSession: input.crossSession,
    };
    const data = projection === 'summary' ? { projection, facts: result.facts.map(({ evidenceIds: _evidenceIds, ...fact }) => ({ ...fact, evidenceIds: undefined })), traceId: result.traceId, workflowRunId: input.workflowRunId, scope: scopeInfo } : { ...result, projection, workflowRunId: input.workflowRunId, scope: scopeInfo }; 
    const metrics = measureRecallResponse(data); profiler?.mark('response'); const response = apiSuccess(requestId, data, { workflowRunId: input.workflowRunId, state: classifyOperationalState({ ok: true, status: 200, resultCount: result.facts.length }), trace: { traceId: result.traceId } }); if (profiler?.snapshot().enabled) { const timing = profiler.snapshot(); const pool = timing.pool ? `, poolWaiting=${timing.pool.waiting}, poolTotal=${timing.pool.total}` : ''; const lease = timing.lease ? `, leaseSequence=${timing.lease.sequence}, leaseWait=${timing.lease.waitMs}` : ''; response.headers.set('server-timing', `${Object.entries(timing.stages).map(([key, value]) => `${key};dur=${value}`).join(', ')}${pool}${lease}`); response.headers.set('x-recall-facts', String(metrics.facts)); response.headers.set('x-recall-evidence', String(metrics.evidence)); response.headers.set('x-recall-result-bytes', String(metrics.bytes)); } return recordResponse('recall', startedAt, response, input); }
  catch (error) { const message = error instanceof z.ZodError ? 'invalid recall request' : error instanceof Error ? error.message : 'recall request failed'; const status = message.includes('scope') ? 403 : 400; return recordResponse('recall', startedAt, apiFailure(requestId, message, classifyOperationalState({ ok: false, status }), status, { retryable: false }), input); }
};

export const readScope = async (request: Request): Promise<{ tenantId: string; bankId: string }> => {
  const body = await request.clone().json() as { tenantId?: unknown; bankId?: unknown };
  if (typeof body.tenantId !== 'string' || typeof body.bankId !== 'string') throw new Error('invalid runtime scope');
  return { tenantId: body.tenantId, bankId: body.bankId };
};

export const readProjectScope = async (request: Request): Promise<{ tenantId: string; bankId: string; projectId: string }> => {
  const body = await request.clone().json().catch(() => ({})) as { tenantId?: unknown; bankId?: unknown; projectId?: unknown };
  if (typeof body.tenantId === 'string' && typeof body.bankId === 'string' && typeof body.projectId === 'string') {
    return { tenantId: body.tenantId, bankId: body.bankId, projectId: body.projectId };
  }
  const tenantId = request.headers.get('x-dev-tenant-id');
  const bankId = request.headers.get('x-dev-bank-id');
  const projectId = request.headers.get('x-dev-project-id');
  if (tenantId && bankId && projectId) return { tenantId, bankId, projectId };
  throw new Error('invalid runtime project scope');
};
