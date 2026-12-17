'use client';

import React, { useState, useEffect } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';

interface EntityData {
  entity: {
    id: string;
    name: string;
    type: string;
    description?: string;
    confidence: number;
    importance: number;
    occurrenceCount: number;
    createdAt: string;
    updatedAt: string;
  } | null;
  facts: Array<{
    id: string;
    entity: string;
    category: string;
    claim: string;
    confidence: number;
    importance: number;
    occurrences: number;
    memoryTier: string;
    sessionId?: string;
    agentId?: string;
    userId?: string;
    entityIds?: string[];
    createdAt: string;
    supersedesFactId?: string;
    contradictedByFactId?: string;
    utilityScore?: number;
    injectionCount: number;
    helpfulCount: number;
  }>;
  relationships: Array<{
    id: string;
    sourceEntityId: string;
    targetEntityId: string;
    relationType: string;
    validAt: string;
    invalidAt?: string;
    confidence: number;
    metadata?: Record<string, any>;
    sourceSessionId?: string;
    hop: number;
    source: { name: string; type: string; id: string };
    target: { name: string; type: string; id: string };
  }>;
  neighborhood: {
    nodes: Array<{
      id: string;
      name: string;
      type: string;
      confidence: number;
      importance: number;
      occurrenceCount: number;
      isFocus: boolean;
    }>;
    edges: Array<{
      id: string;
      source: string;
      target: string;
      relationType: string;
      confidence: number;
    }>;
  };
  history: Array<{
    date: string;
    factCount: number;
    avgConfidence: number;
    avgImportance: number;
    byTier: { core: number; archival: number; recall: number };
  }>;
}

export default function EntityPage() {
  const params = useParams();
  const entityId = params.id as string;
  
  const [data, setData] = useState<EntityData | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'overview' | 'facts' | 'relationships' | 'history'>('overview');

  useEffect(() => {
    const fetchEntity = async () => {
      setIsLoading(true);
      setError(null);
      
      try {
        const response = await fetch(`/api/v1/graph/entity/${entityId}?hops=2&includeFacts=true&includeHistory=true`);
        
        if (!response.ok) {
          const err = await response.json();
          throw new Error(err.error || 'Failed to fetch entity');
        }
        
        const result = await response.json();
        if (result.ok) {
          setData(result.data);
        } else {
          throw new Error(result.error || 'Failed to fetch entity');
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unknown error');
      } finally {
        setIsLoading(false);
      }
    };

    fetchEntity();
  }, [entityId]);

  if (isLoading) {
    return (
      <div className="min-h-screen bg-gray-50 dark:bg-gray-900 flex items-center justify-center">
        <div className="animate-spin rounded-full h-12 w-12 border-4 border-blue-500 border-t-transparent"></div>
      </div>
    );
  }

  if (error || !data?.entity) {
    return (
      <div className="min-h-screen bg-gray-50 dark:bg-gray-900 flex items-center justify-center">
        <div className="text-center p-8">
          <svg className="w-16 h-16 text-red-500 mx-auto mb-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
          </svg>
          <h2 className="text-xl font-semibold text-gray-900 dark:text-white mb-2">Entity Not Found</h2>
          <p className="text-gray-600 dark:text-gray-400 mb-4">{error || 'The requested entity does not exist'}</p>
          <Link href="/dashboard/graph" className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors">
            Back to Graph
          </Link>
        </div>
      </div>
    );
  }

  const entity = data.entity;
  const typeColors: Record<string, string> = {
    Person: 'bg-purple-500', Project: 'bg-blue-500', Concept: 'bg-green-500',
    Bug: 'bg-red-500', Feature: 'bg-amber-500', File: 'bg-gray-500',
    Tool: 'bg-pink-500', Decision: 'bg-purple-500', Error: 'bg-red-500',
    Preference: 'bg-cyan-500', Other: 'bg-gray-400',
  };
  const bgColor = typeColors[entity.type] || typeColors.Other;

  const formatDate = (dateStr: string) => {
    try {
      return new Date(dateStr).toLocaleString();
    } catch {
      return dateStr;
    }
  };

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900">
      {/* Header */}
      <header className="bg-white dark:bg-gray-900 border-b border-gray-200 dark:border-gray-800 sticky top-0 z-10">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex items-center justify-between h-16">
            <div className="flex items-center gap-4">
              <Link href="/dashboard/graph" className="p-2 text-gray-500 hover:text-gray-700 dark:hover:text-gray-300 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors">
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 19l-7-7m0 0l7-7m-7 7h18" />
                </svg>
              </Link>
              <div>
                <h1 className="text-xl font-semibold text-gray-900 dark:text-white">{entity.name}</h1>
                <p className="text-sm text-gray-500 dark:text-gray-400">{entity.type}</p>
              </div>
            </div>
            <div className="flex items-center gap-3">
              <span className={`inline-flex items-center px-3 py-1 text-xs font-medium rounded-full ${bgColor} text-white`}>
                {entity.type}
              </span>
            </div>
          </div>
        </div>
      </header>

      {/* Content */}
      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6">
        {/* Entity Overview Card */}
        <div className="mb-6">
          <div className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 overflow-hidden">
            <div className="p-6">
              <div className="flex flex-col lg:flex-row lg:items-center gap-6">
                <div className={`w-20 h-20 rounded-2xl flex items-center justify-center flex-shrink-0 ${bgColor}`}>
                  <span className="text-white text-3xl font-bold">{entity.name.charAt(0)}</span>
                </div>
                
                <div className="flex-1">
                  <div className="flex items-center gap-3 mb-2">
                    <h2 className="text-2xl font-bold text-gray-900 dark:text-white">{entity.name}</h2>
                    {entity.description && (
                      <p className="text-gray-600 dark:text-gray-400 mt-1">{entity.description}</p>
                    )}
                  </div>
                  
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-sm">
                    <div className="bg-gray-50 dark:bg-gray-700 p-3 rounded-lg">
                      <p className="text-gray-500 dark:text-gray-400 text-xs uppercase tracking-wider">Confidence</p>
                      <p className="text-2xl font-bold text-gray-900 dark:text-white">{Math.round(entity.confidence * 100)}%</p>
                    </div>
                    <div className="bg-gray-50 dark:bg-gray-700 p-3 rounded-lg">
                      <p className="text-gray-500 dark:text-gray-400 text-xs uppercase tracking-wider">Importance</p>
                      <p className="text-2xl font-bold text-gray-900 dark:text-white">{Math.round(entity.importance)}</p>
                    </div>
                    <div className="bg-gray-50 dark:bg-gray-700 p-3 rounded-lg">
                      <p className="text-gray-500 dark:text-gray-400 text-xs uppercase tracking-wider">Occurrences</p>
                      <p className="text-2xl font-bold text-gray-900 dark:text-white">{entity.occurrenceCount}</p>
                    </div>
                    <div className="bg-gray-50 dark:bg-gray-700 p-3 rounded-lg">
                      <p className="text-gray-500 dark:text-gray-400 text-xs uppercase tracking-wider">Linked Facts</p>
                      <p className="text-2xl font-bold text-gray-900 dark:text-white">{data.facts.length}</p>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-4 text-sm text-gray-500 dark:text-gray-400">
                  <div>
                    <p className="text-xs uppercase tracking-wider">Created</p>
                    <p>{formatDate(entity.createdAt)}</p>
                  </div>
                  <div>
                    <p className="text-xs uppercase tracking-wider">Updated</p>
                    <p>{formatDate(entity.updatedAt)}</p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Tabs */}
        <div className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 overflow-hidden">
          {/* Tab Navigation */}
          <nav className="border-b border-gray-200 dark:border-gray-700" aria-label="Tabs">
            <ul className="flex flex-wrap -mb-px text-sm font-medium text-center" role="tablist">
              <li role="presentation">
                <button
                  role="tab"
                  aria-selected={activeTab === 'overview'}
                  onClick={() => setActiveTab('overview')}
                  className={`inline-flex items-center gap-2 px-4 py-3 border-b-2 transition-colors ${
                    activeTab === 'overview'
                      ? 'border-blue-500 text-blue-600 dark:text-blue-400'
                      : 'border-transparent text-gray-500 hover:text-gray-700 dark:hover:text-gray-300'
                  }`}
                  id="overview-tab"
                >
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
                  </svg>
                  Overview
                </button>
              </li>
              <li role="presentation">
                <button
                  role="tab"
                  aria-selected={activeTab === 'facts'}
                  onClick={() => setActiveTab('facts')}
                  className={`inline-flex items-center gap-2 px-4 py-3 border-b-2 transition-colors ${
                    activeTab === 'facts'
                      ? 'border-blue-500 text-blue-600 dark:text-blue-400'
                      : 'border-transparent text-gray-500 hover:text-gray-700 dark:hover:text-gray-300'
                  }`}
                  id="facts-tab"
                >
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                  </svg>
                  Facts ({data.facts.length})
                </button>
              </li>
              <li role="presentation">
                <button
                  role="tab"
                  aria-selected={activeTab === 'relationships'}
                  onClick={() => setActiveTab('relationships')}
                  className={`inline-flex items-center gap-2 px-4 py-3 border-b-2 transition-colors ${
                    activeTab === 'relationships'
                      ? 'border-blue-500 text-blue-600 dark:text-blue-400'
                      : 'border-transparent text-gray-500 hover:text-gray-700 dark:hover:text-gray-300'
                  }`}
                  id="relationships-tab"
                >
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.102 1.101" />
                  </svg>
                  Relationships ({data.relationships.length})
                </button>
              </li>
              <li role="presentation">
                <button
                  role="tab"
                  aria-selected={activeTab === 'history'}
                  onClick={() => setActiveTab('history')}
                  className={`inline-flex items-center gap-2 px-4 py-3 border-b-2 transition-colors ${
                    activeTab === 'history'
                      ? 'border-blue-500 text-blue-600 dark:text-blue-400'
                      : 'border-transparent text-gray-500 hover:text-gray-700 dark:hover:text-gray-300'
                  }`}
                  id="history-tab"
                >
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                  </svg>
                  History
                </button>
              </li>
            </ul>
          </nav>

          {/* Tab Panels */}
          <div className="p-6">
            {activeTab === 'overview' && (
              <div className="space-y-6">
                {/* Neighborhood Graph */}
                {data.neighborhood.nodes.length > 1 && (
                  <div>
                    <h3 className="text-lg font-semibold text-gray-900 dark:text-white mb-4">Neighborhood (1-hop)</h3>
                    <div className="bg-gray-50 dark:bg-gray-700 rounded-lg p-4">
                      <div className="flex flex-wrap gap-2">
                        {data.neighborhood.nodes.slice(0, 20).map((node) => (
                          <Link
                            key={node.id}
                            href={`/dashboard/graph/entity/${node.id}`}
                            className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg text-sm transition-colors ${
                              node.isFocus
                                ? 'bg-blue-100 dark:bg-blue-900 text-blue-800 dark:text-blue-200 font-medium'
                                : 'bg-white dark:bg-gray-600 text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-500'
                            }`}
                          >
                            <span className={`w-2 h-2 rounded-full ${{
                              Person: 'bg-purple-500', Project: 'bg-blue-500', Concept: 'bg-green-500',
                              Bug: 'bg-red-500', Feature: 'bg-amber-500', File: 'bg-gray-500',
                              Tool: 'bg-pink-500', Decision: 'bg-purple-500', Error: 'bg-red-500',
                              Preference: 'bg-cyan-500', Other: 'bg-gray-400',
                            }[node.type] || 'bg-gray-400'}`} />
                            {node.name}
                            <span className="text-xs text-gray-500 dark:text-gray-400">({node.occurrenceCount})</span>
                          </Link>
                        ))}
                        {data.neighborhood.nodes.length > 20 && (
                          <span className="px-3 py-1.5 text-sm text-gray-500 dark:text-gray-400">
                            +{data.neighborhood.nodes.length - 20} more
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                )}

                {/* Quick Stats */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div className="bg-gray-50 dark:bg-gray-700 p-4 rounded-lg">
                    <p className="text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">Total Relationships</p>
                    <p className="text-3xl font-bold text-gray-900 dark:text-white">{data.relationships.length}</p>
                  </div>
                  <div className="bg-gray-50 dark:bg-gray-700 p-4 rounded-lg">
                    <p className="text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">Direct Connections</p>
                    <p className="text-3xl font-bold text-gray-900 dark:text-white">
                      {data.relationships.filter(r => r.hop === 1).length}
                    </p>
                  </div>
                  <div className="bg-gray-50 dark:bg-gray-700 p-4 rounded-lg">
                    <p className="text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">History Points</p>
                    <p className="text-3xl font-bold text-gray-900 dark:text-white">{data.history.length}</p>
                  </div>
                </div>
              </div>
            )}

            {activeTab === 'facts' && (
              <div className="space-y-4">
                <div className="flex items-center justify-between mb-4">
                  <h3 className="text-lg font-semibold text-gray-900 dark:text-white">Linked Facts</h3>
                  <select
                    className="px-3 py-2 text-sm border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                    onChange={(e) => console.log('Sort by:', e.target.value)}
                  >
                    <option value="importance">Sort by Importance</option>
                    <option value="confidence">Sort by Confidence</option>
                    <option value="date">Sort by Date</option>
                    <option value="tier">Sort by Tier</option>
                  </select>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider border-b border-gray-200 dark:border-gray-700">
                        <th className="pb-3 px-4">Claim</th>
                        <th className="pb-3 px-4">Category</th>
                        <th className="pb-3 px-4">Tier</th>
                        <th className="pb-3 px-4">Confidence</th>
                        <th className="pb-3 px-4">Importance</th>
                        <th className="pb-3 px-4">Created</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-200 dark:divide-gray-700">
                      {data.facts.map((fact) => (
                        <tr key={fact.id} className="hover:bg-gray-50 dark:hover:bg-gray-700/50">
                          <td className="py-3 px-4 text-gray-900 dark:text-white max-w-md truncate">{fact.claim}</td>
                          <td className="py-3 px-4">
                            <span className="px-2 py-0.5 text-xs font-medium rounded-full bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300">
                              {fact.category}
                            </span>
                          </td>
                          <td className="py-3 px-4">
                            <span className={`px-2 py-0.5 text-xs font-medium rounded-full ${
                              fact.memoryTier === 'core' ? 'bg-red-100 dark:bg-red-900 text-red-800 dark:text-red-200' :
                              fact.memoryTier === 'archival' ? 'bg-blue-100 dark:bg-blue-900 text-blue-800 dark:text-blue-200' :
                              'bg-green-100 dark:bg-green-900 text-green-800 dark:text-green-200'
                            }`}>
                              {fact.memoryTier}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-gray-900 dark:text-white">{Math.round(fact.confidence * 100)}%</td>
                          <td className="py-3 px-4 text-gray-900 dark:text-white">{Math.round(fact.importance)}</td>
                          <td className="py-3 px-4 text-gray-500 dark:text-gray-400">{formatDate(fact.createdAt)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {data.facts.length === 0 && (
                  <div className="text-center py-12 text-gray-500 dark:text-gray-400">
                    No facts linked to this entity
                  </div>
                )}
              </div>
            )}

            {activeTab === 'relationships' && (
              <div className="space-y-4">
                <h3 className="text-lg font-semibold text-gray-900 dark:text-white">Relationships ({data.relationships.length})</h3>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider border-b border-gray-200 dark:border-gray-700">
                        <th className="pb-3 px-4">Source</th>
                        <th className="pb-3 px-4">Type</th>
                        <th className="pb-3 px-4">Target</th>
                        <th className="pb-3 px-4">Confidence</th>
                        <th className="pb-3 px-4">Hop</th>
                        <th className="pb-3 px-4">Valid From</th>
                        <th className="pb-3 px-4">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-200 dark:divide-gray-700">
                      {data.relationships.map((rel) => (
                        <tr key={rel.id} className="hover:bg-gray-50 dark:hover:bg-gray-700/50">
                          <td className="py-3 px-4">
                            <Link href={`/dashboard/graph/entity/${rel.source.id}`} className="text-blue-600 dark:text-blue-400 hover:underline">
                              {rel.source.name}
                            </Link>
                          </td>
                          <td className="py-3 px-4">
                            <span className="px-2 py-0.5 text-xs font-medium rounded-full bg-purple-100 dark:bg-purple-900 text-purple-800 dark:text-purple-200">
                              {rel.relationType.replace(/_/g, ' ')}
                            </span>
                          </td>
                          <td className="py-3 px-4">
                            <Link href={`/dashboard/graph/entity/${rel.target.id}`} className="text-blue-600 dark:text-blue-400 hover:underline">
                              {rel.target.name}
                            </Link>
                          </td>
                          <td className="py-3 px-4 text-gray-900 dark:text-white">{Math.round(rel.confidence * 100)}%</td>
                          <td className="py-3 px-4 text-gray-900 dark:text-white">{rel.hop}</td>
                          <td className="py-3 px-4 text-gray-500 dark:text-gray-400">{formatDate(rel.validAt)}</td>
                          <td className="py-3 px-4">
                            <span className={`px-2 py-0.5 text-xs font-medium rounded-full ${
                              rel.invalidAt && new Date(rel.invalidAt) < new Date()
                                ? 'bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-400'
                                : 'bg-green-100 dark:bg-green-900 text-green-800 dark:text-green-200'
                            }`}>
                              {rel.invalidAt && new Date(rel.invalidAt) < new Date() ? 'Ended' : 'Active'}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {data.relationships.length === 0 && (
                  <div className="text-center py-12 text-gray-500 dark:text-gray-400">
                    No relationships found
                  </div>
                )}
              </div>
            )}

            {activeTab === 'history' && (
              <div className="space-y-4">
                <h3 className="text-lg font-semibold text-gray-900 dark:text-white">Temporal Evolution</h3>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider border-b border-gray-200 dark:border-gray-700">
                        <th className="pb-3 px-4">Date</th>
                        <th className="pb-3 px-4">Facts Added</th>
                        <th className="pb-3 px-4">Avg Confidence</th>
                        <th className="pb-3 px-4">Avg Importance</th>
                        <th className="pb-3 px-4">Core</th>
                        <th className="pb-3 px-4">Archival</th>
                        <th className="pb-3 px-4">Recall</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-200 dark:divide-gray-700">
                      {data.history.map((point) => (
                        <tr key={point.date} className="hover:bg-gray-50 dark:hover:bg-gray-700/50">
                          <td className="py-3 px-4 text-gray-900 dark:text-white">{point.date.split('T')[0]}</td>
                          <td className="py-3 px-4 text-gray-900 dark:text-white">{point.factCount}</td>
                          <td className="py-3 px-4 text-gray-900 dark:text-white">{point.avgConfidence}%</td>
                          <td className="py-3 px-4 text-gray-900 dark:text-white">{Math.round(point.avgImportance)}</td>
                          <td className="py-3 px-4 text-red-600 dark:text-red-400">{point.byTier.core}</td>
                          <td className="py-3 px-4 text-blue-600 dark:text-blue-400">{point.byTier.archival}</td>
                          <td className="py-3 px-4 text-green-600 dark:text-green-400">{point.byTier.recall}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {data.history.length === 0 && (
                  <div className="text-center py-12 text-gray-500 dark:text-gray-400">
                    No history data available
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}