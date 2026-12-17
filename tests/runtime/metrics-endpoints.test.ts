import { describe, it, expect, beforeEach } from 'vitest';
import { TestRepository } from '../../lib/runtime/repositories/test-double';
import { getCaptureStatus, recordCapture, resetCaptureStatus } from '../../lib/runtime/capture-status';
import { runtimeMetrics } from '../../lib/runtime/live-metrics';
import { projectDashboardMetrics } from '../../lib/runtime/project-dashboard-metrics';

describe('Metrics Endpoints Foundation', () => {
  beforeEach(() => {
    resetCaptureStatus();
    // Clear runtime metrics by creating a new registry (in tests we can't reset the singleton easily)
  });

  it('capture-status provides baseline metrics', () => {
    const status = getCaptureStatus();
    expect(status).toHaveProperty('state', 'uncaptured');
    expect(status.received).toBe(0);
    expect(status.failed).toBe(0);
  });

  it('capture-status tracks stages correctly', () => {
    recordCapture('received');
    recordCapture('normalized');
    recordCapture('persisted');
    recordCapture('queued');
    recordCapture('processed');
    recordCapture('skipped_redaction');
    
    const status = getCaptureStatus();
    expect(status.received).toBe(1);
    expect(status.normalized).toBe(1);
    expect(status.persisted).toBe(1);
    expect(status.queued).toBe(1);
    expect(status.processed).toBe(1);
    expect(status.skippedRedaction).toBe(1);
    expect(status.state).toBe('processed');
  });

  it('runtime-metrics records operations', () => {
    runtimeMetrics.record({ operation: 'recall', durationMs: 50, outcome: 'success' });
    runtimeMetrics.record({ operation: 'recall', durationMs: 100, outcome: 'success' });
    runtimeMetrics.record({ operation: 'retain', durationMs: 30, outcome: 'success' });
    runtimeMetrics.record({ operation: 'mcp', durationMs: 200, outcome: 'failure', toolName: 'search_graph' });
    
    const snapshot = runtimeMetrics.snapshot();
    expect(snapshot.operations.recall).toBe(2);
    expect(snapshot.operations.retain).toBe(1);
    expect(snapshot.operations.mcp).toBe(1);
    expect(snapshot.successes).toBe(3);
    expect(snapshot.failures).toBe(1);
    expect(snapshot.latency.p50Ms).toBeGreaterThan(0);
    expect(snapshot.mcpTools.search_graph).toBe(1);
  });

  it('project-dashboard-metrics tracks per-project operations', () => {
    const scope = { tenantId: 't1', bankId: 'b1', projectId: 'p1' };
    
    projectDashboardMetrics.recordProjectOperation(scope, { 
      operation: 'recall', 
      durationMs: 50, 
      outcome: 'success', 
      app: 'opencode',
      stages: { semantic: 10, bm25: 15 }
    });
    
    projectDashboardMetrics.recordProjectOperation(scope, { 
      operation: 'recall', 
      durationMs: 80, 
      outcome: 'success', 
      app: 'opencode',
      stages: { semantic: 20, bm25: 25 }
    });
    
    const snapshot = projectDashboardMetrics.snapshot(scope);
    expect(snapshot.operations.recall).toBe(2);
    expect(snapshot.successes).toBe(2);
    expect(snapshot.latency.measured).toBe(true);
    expect(snapshot.stages.semantic?.measured).toBe(true);
    expect(snapshot.stages.bm25?.measured).toBe(true);
    expect(snapshot.apps.opencode.successes).toBe(2);
  });
});