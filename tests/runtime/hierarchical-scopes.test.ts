import { describe, it, expect, beforeEach } from 'vitest';
import { TestRepository } from '../../lib/runtime/repositories/test-double';
import { recallMemory } from '../../lib/runtime/retrieval/service';
import type { RetrievalRequest } from '../../lib/runtime/contracts';

describe('Hierarchical Scopes in Recall', () => {
  let repository: TestRepository;
  const baseScope = { tenantId: 't1', bankId: 'b1' };

  beforeEach(() => {
    repository = new TestRepository('t1');
  });

  it('filters facts by session_id', async () => {
    await repository.appendRevision({
      ...baseScope,
      id: 'fact-1',
      revision: 1,
      claim: 'User prefers TypeScript',
      confidence: 0.8,
      evidenceIds: ['e-1'],
      createdAt: '2026-01-01T00:00:00.000Z',
      sessionId: 'session-1',
      agentId: 'opencode',
      userId: 'user-1',
      memoryTier: 'archival',
    });
    await repository.appendRevision({
      ...baseScope,
      id: 'fact-2',
      revision: 1,
      claim: 'User prefers Python',
      confidence: 0.8,
      evidenceIds: ['e-2'],
      createdAt: '2026-01-01T00:00:00.000Z',
      sessionId: 'session-2',
      agentId: 'opencode',
      userId: 'user-1',
      memoryTier: 'archival',
    });

    const request: RetrievalRequest = {
      ...baseScope,
      query: 'prefers',
      limit: 10,
      sessionId: 'session-1',
    };

    const result = await recallMemory(request, repository);
    expect(result.facts.length).toBe(1);
    expect(result.facts[0].claim).toBe('User prefers TypeScript');
    expect(result.facts[0].sessionId).toBe('session-1');
  });

  it('filters facts by agent_id', async () => {
    await repository.appendRevision({
      ...baseScope,
      id: 'fact-1',
      revision: 1,
      claim: 'Agent A made a decision',
      confidence: 0.8,
      evidenceIds: ['e-1'],
      createdAt: '2026-01-01T00:00:00.000Z',
      sessionId: 'session-1',
      agentId: 'agent-a',
      userId: 'user-1',
      memoryTier: 'archival',
    });
    await repository.appendRevision({
      ...baseScope,
      id: 'fact-2',
      revision: 1,
      claim: 'Agent B made a decision',
      confidence: 0.8,
      evidenceIds: ['e-2'],
      createdAt: '2026-01-01T00:00:00.000Z',
      sessionId: 'session-1',
      agentId: 'agent-b',
      userId: 'user-1',
      memoryTier: 'archival',
    });

    const request: RetrievalRequest = {
      ...baseScope,
      query: 'decision',
      limit: 10,
      agentId: 'agent-a',
    };

    const result = await recallMemory(request, repository);
    expect(result.facts.length).toBe(1);
    expect(result.facts[0].claim).toBe('Agent A made a decision');
    expect(result.facts[0].agentId).toBe('agent-a');
  });

  it('filters facts by user_id', async () => {
    await repository.appendRevision({
      ...baseScope,
      id: 'fact-1',
      revision: 1,
      claim: 'User 1 preference',
      confidence: 0.8,
      evidenceIds: ['e-1'],
      createdAt: '2026-01-01T00:00:00.000Z',
      sessionId: 'session-1',
      agentId: 'opencode',
      userId: 'user-1',
      memoryTier: 'archival',
    });
    await repository.appendRevision({
      ...baseScope,
      id: 'fact-2',
      revision: 1,
      claim: 'User 2 preference',
      confidence: 0.8,
      evidenceIds: ['e-2'],
      createdAt: '2026-01-01T00:00:00.000Z',
      sessionId: 'session-1',
      agentId: 'opencode',
      userId: 'user-2',
      memoryTier: 'archival',
    });

    const request: RetrievalRequest = {
      ...baseScope,
      query: 'preference',
      limit: 10,
      userId: 'user-1',
    };

    const result = await recallMemory(request, repository);
    expect(result.facts.length).toBe(1);
    expect(result.facts[0].claim).toBe('User 1 preference');
    expect(result.facts[0].userId).toBe('user-1');
  });

  it('filters facts by memory_tier', async () => {
    await repository.appendRevision({
      ...baseScope,
      id: 'fact-1',
      revision: 1,
      claim: 'Core fact',
      confidence: 0.8,
      evidenceIds: ['e-1'],
      createdAt: '2026-01-01T00:00:00.000Z',
      sessionId: 'session-1',
      agentId: 'opencode',
      userId: 'user-1',
      memoryTier: 'core',
    });
    await repository.appendRevision({
      ...baseScope,
      id: 'fact-2',
      revision: 1,
      claim: 'Archival fact',
      confidence: 0.8,
      evidenceIds: ['e-2'],
      createdAt: '2026-01-01T00:00:00.000Z',
      sessionId: 'session-1',
      agentId: 'opencode',
      userId: 'user-1',
      memoryTier: 'archival',
    });
    await repository.appendRevision({
      ...baseScope,
      id: 'fact-3',
      revision: 1,
      claim: 'Recall fact',
      confidence: 0.8,
      evidenceIds: ['e-3'],
      createdAt: '2026-01-01T00:00:00.000Z',
      sessionId: 'session-1',
      agentId: 'opencode',
      userId: 'user-1',
      memoryTier: 'recall',
    });

    const request: RetrievalRequest = {
      ...baseScope,
      query: 'fact',
      limit: 10,
      memoryTier: 'core',
    };

    const result = await recallMemory(request, repository);
    expect(result.facts.length).toBe(1);
    expect(result.facts[0].claim).toBe('Core fact');
    expect(result.facts[0].memoryTier).toBe('core');
  });

  it('crossSession aggregates across sessions for a user', async () => {
    await repository.appendRevision({
      ...baseScope,
      id: 'fact-1',
      revision: 1,
      claim: 'Session 1: User prefers TypeScript',
      confidence: 0.8,
      evidenceIds: ['e-1'],
      createdAt: '2026-01-01T00:00:00.000Z',
      sessionId: 'session-1',
      agentId: 'opencode',
      userId: 'user-1',
      memoryTier: 'archival',
    });
    await repository.appendRevision({
      ...baseScope,
      id: 'fact-2',
      revision: 1,
      claim: 'Session 2: User prefers React',
      confidence: 0.8,
      evidenceIds: ['e-2'],
      createdAt: '2026-01-02T00:00:00.000Z',
      sessionId: 'session-2',
      agentId: 'opencode',
      userId: 'user-1',
      memoryTier: 'archival',
    });
    await repository.appendRevision({
      ...baseScope,
      id: 'fact-3',
      revision: 1,
      claim: 'Session 3: User prefers Tailwind',
      confidence: 0.8,
      evidenceIds: ['e-3'],
      createdAt: '2026-01-03T00:00:00.000Z',
      sessionId: 'session-3',
      agentId: 'opencode',
      userId: 'user-1',
      memoryTier: 'archival',
    });

    const request: RetrievalRequest = {
      ...baseScope,
      query: 'prefers',
      limit: 10,
      userId: 'user-1',
      crossSession: true,
    };

    const result = await recallMemory(request, repository);
    expect(result.facts.length).toBe(3);
    const claims = result.facts.map(f => f.claim).sort();
    expect(claims).toContain('Session 1: User prefers TypeScript');
    expect(claims).toContain('Session 2: User prefers React');
    expect(claims).toContain('Session 3: User prefers Tailwind');
  });

  it('crossSession does not return other users facts', async () => {
    await repository.appendRevision({
      ...baseScope,
      id: 'fact-1',
      revision: 1,
      claim: 'User 1 preference',
      confidence: 0.8,
      evidenceIds: ['e-1'],
      createdAt: '2026-01-01T00:00:00.000Z',
      sessionId: 'session-1',
      agentId: 'opencode',
      userId: 'user-1',
      memoryTier: 'archival',
    });
    await repository.appendRevision({
      ...baseScope,
      id: 'fact-2',
      revision: 1,
      claim: 'User 2 preference',
      confidence: 0.8,
      evidenceIds: ['e-2'],
      createdAt: '2026-01-01T00:00:00.000Z',
      sessionId: 'session-1',
      agentId: 'opencode',
      userId: 'user-2',
      memoryTier: 'archival',
    });

    const request: RetrievalRequest = {
      ...baseScope,
      query: 'preference',
      limit: 10,
      userId: 'user-1',
      crossSession: true,
    };

    const result = await recallMemory(request, repository);
    expect(result.facts.length).toBe(1);
    expect(result.facts[0].claim).toBe('User 1 preference');
  });
});

