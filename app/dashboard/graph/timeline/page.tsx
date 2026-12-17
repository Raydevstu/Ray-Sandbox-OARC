'use client';

import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import Link from 'next/link';

interface TimelineData {
  events: Array<{
    id: string;
    type: 'fact' | 'relationship';
    timestamp: string;
    entity?: string;
    category?: string;
    claim?: string;
    confidence?: number;
    importance?: number;
    memoryTier?: string;
    sessionId?: string;
    agentId?: string;
    userId?: string;
    relationType?: string;
    validAt?: string;
    invalidAt?: string;
    source?: { id: string; name: string; type: string };
    target?: { id: string; name: string; type: string };
  }>;
  entityTimelines: Record<string, {
    entityId: string;
    points: Array<{
      period: string;
      count: number;
      facts: number;
      relationships: number;
      avgConfidence: number;
      events: any[];
    }>;
    totalFacts: number;
    totalRelationships: number;
  }>;
  relationshipEvents: any[];
  summary: {
    totalEvents: number;
    dateRange: { start: string; end: string };
    granularity: string;
  };
}

interface TimelineFilters {
  startDate: string;
  endDate: string;
  granularity: 'hour' | 'day' | 'week' | 'month';
  entityIds: string[];
  eventTypes: string[];
  limit: number;
}

// Helper functions for className generation
function getEventButtonClassName(selectedEvent: TimelineData['events'][0] | null, event: TimelineData['events'][0]): string {
  const base = 'w-full px-4 py-3 text-left transition-colors ';
  if (selectedEvent?.id === event.id) {
    return base + 'bg-blue-50 dark:bg-blue-900/30';
  }
  return base + 'hover:bg-gray-50 dark:hover:bg-gray-700/50';
}

function getEventTypeBadgeClassName(eventType: string): string {
  if (eventType === 'fact') {
    return 'px-1.5 py-0.5 rounded text-xs font-medium bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300';
  }
  return 'px-1.5 py-0.5 rounded text-xs font-medium bg-purple-100 dark:bg-purple-900 text-purple-800 dark:text-purple-200';
}

function getMemoryTierBadgeClassName(tier: string): string {
  switch (tier) {
    case 'core':
      return 'px-1.5 py-0.5 rounded text-xs font-medium bg-red-100 dark:bg-red-900 text-red-800 dark:text-red-200';
    case 'archival':
      return 'px-1.5 py-0.5 rounded text-xs font-medium bg-blue-100 dark:bg-blue-900 text-blue-800 dark:text-blue-200';
    case 'recall':
      return 'px-1.5 py-0.5 rounded text-xs font-medium bg-green-100 dark:bg-green-900 text-green-800 dark:text-green-200';
    default:
      return 'px-1.5 py-0.5 rounded text-xs font-medium bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300';
  }
}

function getRelationshipStatusClassName(invalidAt?: string): string {
  const isEnded = invalidAt && new Date(invalidAt) < new Date();
  if (isEnded) {
    return 'px-2 py-0.5 text-xs font-medium rounded-full bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-400';
  }
  return 'px-2 py-0.5 text-xs font-medium rounded-full bg-green-100 dark:bg-green-900 text-green-800 dark:text-green-200';
}

function getSelectedEventMemoryTierClassName(tier?: string): string {
  switch (tier) {
    case 'core':
      return 'px-2 py-0.5 text-xs font-medium rounded-full bg-red-100 dark:bg-red-900 text-red-800 dark:text-red-200';
    case 'archival':
      return 'px-2 py-0.5 text-xs font-medium rounded-full bg-blue-100 dark:bg-blue-900 text-blue-800 dark:text-blue-200';
    case 'recall':
      return 'px-2 py-0.5 text-xs font-medium rounded-full bg-green-100 dark:bg-green-900 text-green-800 dark:text-green-200';
    default:
      return 'px-2 py-0.5 text-xs font-medium rounded-full bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300';
  }
}

function getSelectedEventStatusClassName(invalidAt?: string): string {
  const isEnded = invalidAt && new Date(invalidAt) < new Date();
  if (isEnded) {
    return 'px-2 py-0.5 text-xs font-medium rounded-full bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-400';
  }
  return 'px-2 py-0.5 text-xs font-medium rounded-full bg-green-100 dark:bg-green-900 text-green-800 dark:text-green-200';
}

export default function TimelinePage() {
  const [data, setData] = useState<TimelineData | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filters, setFilters] = useState<TimelineFilters>({
    startDate: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().split('T')[0],
    endDate: new Date().toISOString().split('T')[0],
    granularity: 'day',
    entityIds: [],
    eventTypes: ['fact', 'relationship'],
    limit: 200,
  });
  const [selectedEvent, setSelectedEvent] = useState<TimelineData['events'][0] | null>(null);
  const [viewMode, setViewMode] = useState<'list' | 'chart'>('list');
  const timelineRef = useRef<HTMLDivElement>(null);

  const fetchTimeline = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    
    try {
      const params = new URLSearchParams();
      params.set('startDate', filters.startDate);
      params.set('endDate', filters.endDate);
      params.set('granularity', filters.granularity);
      params.set('limit', filters.limit.toString());
      if (filters.entityIds.length > 0) {
        params.set('entityIds', filters.entityIds.join(','));
      }
      
      const response = await fetch(`/api/v1/graph/timeline?${params.toString()}`);
      
      if (!response.ok) {
        const err = await response.json();
        throw new Error(err.error || 'Failed to fetch timeline');
      }
      
      const result = await response.json();
      if (result.ok) {
        setData(result.data);
      } else {
        throw new Error(result.error || 'Failed to fetch timeline');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unknown error');
    } finally {
      setIsLoading(false);
    }
  }, [filters]);

  useEffect(() => {
    fetchTimeline();
  }, [fetchTimeline]);

  const handleFilterChange = (newFilters: Partial<TimelineFilters>) => {
    setFilters(prev => ({ ...prev, ...newFilters }));
  };

  const formatDate = (dateStr: string) => {
    try {
      return new Date(dateStr).toLocaleString();
    } catch {
      return dateStr;
    }
  };

  const getEventIcon = useCallback((event: TimelineData['events'][0]) => {
    if (event.type === 'fact') {
      return (
        <div className={getMemoryTierBadgeClassName(event.memoryTier || 'archival').replace('px-1.5 py-0.5 rounded text-xs font-medium ', 'w-8 h-8 rounded-full flex items-center justify-center ')}>
          <svg className="w-5 h-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
          </svg>
        </div>
      );
    }
    return (
      <div className="w-8 h-8 rounded-full flex items-center justify-center bg-purple-500">
        <svg className="w-5 h-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.102 1.101" />
        </svg>
      </div>
    );
  }, []);

  // Derived state - must be before early returns for React hooks rules
  const allEvents = data?.events ?? [];
  const filteredEvents = useMemo(() => 
    allEvents.filter(e => filters.eventTypes.includes(e.type)), 
  [allEvents, filters.eventTypes]);

  if (isLoading) {
    return (
      <div className="min-h-screen bg-gray-50 dark:bg-gray-900 flex items-center justify-center">
        <div className="animate-spin rounded-full h-12 w-12 border-4 border-blue-500 border-t-transparent"></div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="min-h-screen bg-gray-50 dark:bg-gray-900 flex items-center justify-center">
        <div className="text-center p-8">
          <svg className="w-16 h-16 text-red-500 mx-auto mb-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
          </svg>
          <h2 className="text-xl font-semibold text-gray-900 dark:text-white mb-2">Failed to load timeline</h2>
          <p className="text-gray-600 dark:text-gray-400 mb-4">{error}</p>
          <button onClick={fetchTimeline} className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors">
            Retry
          </button>
        </div>
      </div>
    );
  }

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
                <h1 className="text-xl font-semibold text-gray-900 dark:text-white">Timeline View</h1>
                <p className="text-sm text-gray-500 dark:text-gray-400">
                  {data?.summary.totalEvents ?? 0} events · {data?.summary.dateRange.start.split('T')[0]} to {data?.summary.dateRange.end.split('T')[0]}
                </p>
              </div>
            </div>
            
            <div className="flex items-center gap-3">
              <div className="flex items-center gap-1 bg-gray-100 dark:bg-gray-800 rounded-lg p-1">
                <button
                  onClick={() => setViewMode('list')}
                  className={`px-3 py-1.5 text-sm font-medium rounded transition-colors ${
                    viewMode === 'list'
                      ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-sm'
                      : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white'
                  }`}
                >
                  List
                </button>
                <button
                  onClick={() => setViewMode('chart')}
                  className={`px-3 py-1.5 text-sm font-medium rounded transition-colors ${
                    viewMode === 'chart'
                      ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-sm'
                      : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white'
                  }`}
                >
                  Chart
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Filters Bar */}
        <div className="px-4 sm:px-6 lg:px-8 py-4 border-t border-gray-200 dark:border-gray-800">
          <div className="flex flex-wrap items-center gap-4">
            <div className="flex items-center gap-2">
              <label className="text-sm text-gray-500 dark:text-gray-400">From</label>
              <input
                type="date"
                value={filters.startDate}
                onChange={(e) => handleFilterChange({ startDate: e.target.value })}
                className="px-3 py-2 text-sm border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            <div className="flex items-center gap-2">
              <label className="text-sm text-gray-500 dark:text-gray-400">To</label>
              <input
                type="date"
                value={filters.endDate}
                onChange={(e) => handleFilterChange({ endDate: e.target.value })}
                className="px-3 py-2 text-sm border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            <div className="flex items-center gap-2">
              <label className="text-sm text-gray-500 dark:text-gray-400">Granularity</label>
              <select
                value={filters.granularity}
                onChange={(e) => handleFilterChange({ granularity: e.target.value as any })}
                className="px-3 py-2 text-sm border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="hour">Hour</option>
                <option value="day">Day</option>
                <option value="week">Week</option>
                <option value="month">Month</option>
              </select>
            </div>
            <div className="flex items-center gap-2">
              <label className="text-sm text-gray-500 dark:text-gray-400">Event Types</label>
              <div className="flex items-center gap-1">
                {['fact', 'relationship'].map((type) => (
                  <label key={type} className="inline-flex items-center gap-1 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={filters.eventTypes.includes(type)}
                      onChange={(e) => handleFilterChange({ 
                        eventTypes: e.target.checked 
                          ? [...filters.eventTypes, type] 
                          : filters.eventTypes.filter(t => t !== type)
                      })}
                      className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500"
                    />
                    <span className="text-sm text-gray-700 dark:text-gray-300 capitalize">{type}</span>
                  </label>
                ))}
              </div>
            </div>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6">
        {viewMode === 'list' ? (
          <div className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 overflow-hidden">
            {selectedEvent && (
              <div className="border-b border-gray-200 dark:border-gray-700 p-4 bg-gray-50 dark:bg-gray-700/50">
                <div className="flex items-start justify-between gap-4">
                  <div className="flex items-center gap-3 flex-1">
                    {getEventIcon(selectedEvent)}
                    <div>
                      <h3 className="font-medium text-gray-900 dark:text-white">
                        {selectedEvent.type === 'fact' ? 'Fact' : 'Relationship'}
                      </h3>
                      <p className="text-sm text-gray-500 dark:text-gray-400">
                        {formatDate(selectedEvent.timestamp)}
                      </p>
                    </div>
                  </div>
                  <button
                    onClick={() => setSelectedEvent(null)}
                    className="p-1 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
                  >
                    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  </button>
                </div>
                
                {selectedEvent.type === 'fact' && (
                  <div className="mt-4 space-y-2 text-sm">
                    <p className="text-gray-900 dark:text-white">{selectedEvent.claim}</p>
                    <div className="flex flex-wrap gap-2">
                      <span className="px-2 py-0.5 text-xs font-medium rounded-full bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300">
                        {selectedEvent.category}
                      </span>
                      <span className={getSelectedEventMemoryTierClassName(selectedEvent.memoryTier)}>
                        {selectedEvent.memoryTier}
                      </span>
                      <span className="px-2 py-0.5 text-xs font-medium rounded-full bg-purple-100 dark:bg-purple-900 text-purple-800 dark:text-purple-200">
                        {Math.round((selectedEvent.confidence || 0) * 100)}% confidence
                      </span>
                    </div>
                  </div>
                )}
                
                {selectedEvent.type === 'relationship' && (
                  <div className="mt-4 space-y-2 text-sm">
                    <div className="flex items-center gap-2">
                      <Link href={`/dashboard/graph/entity/${selectedEvent.source?.id}`} className="text-blue-600 dark:text-blue-400 hover:underline">
                        {selectedEvent.source?.name}
                      </Link>
                      <span className="px-2 py-0.5 text-xs font-medium rounded-full bg-purple-100 dark:bg-purple-900 text-purple-800 dark:text-purple-200">
                        {selectedEvent.relationType?.replace(/_/g, ' ')}
                      </span>
                      <Link href={`/dashboard/graph/entity/${selectedEvent.target?.id}`} className="text-blue-600 dark:text-blue-400 hover:underline">
                        {selectedEvent.target?.name}
                      </Link>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <span className="px-2 py-0.5 text-xs font-medium rounded-full bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300">
                        {Math.round((selectedEvent.confidence || 0) * 100)}% confidence
                      </span>
                      <span className={getSelectedEventStatusClassName(selectedEvent.invalidAt)}>
                        {selectedEvent.invalidAt && new Date(selectedEvent.invalidAt) < new Date() ? 'Ended' : 'Active'}
                      </span>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Events List */}
            <div className="divide-y divide-gray-200 dark:divide-gray-700 max-h-[60vh] overflow-y-auto">
              {filteredEvents.length === 0 ? (
                <div className="p-12 text-center text-gray-500 dark:text-gray-400">
                  No events match the current filters
                </div>
              ) : (
                filteredEvents.map((event) => {
                  return (
                    <button
                      key={event.id}
                      onClick={() => setSelectedEvent(event)}
                      className={getEventButtonClassName(selectedEvent, event)}
                    >
                      <div className="flex items-start gap-3">
                        {getEventIcon(event)}
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center justify-between">
                            <p className="font-medium text-gray-900 dark:text-white truncate">
                              {event.type === 'fact'
                                ? event.claim?.substring(0, 100) + (event.claim && event.claim.length > 100 ? '...' : '')
                                : `${event.source?.name} → ${event.target?.name}`}
                            </p>
                            <span className="text-xs text-gray-500 dark:text-gray-400 whitespace-nowrap ml-2">
                              {formatDate(event.timestamp)}
                            </span>
                          </div>
                          <div className="flex items-center gap-2 mt-1 text-xs text-gray-500 dark:text-gray-400">
                            <span className={getEventTypeBadgeClassName(event.type)}>
                              {event.type}
                            </span>
                            {event.type === 'fact' && event.memoryTier && (
                              <span className={getMemoryTierBadgeClassName(event.memoryTier)}>
                                {event.memoryTier}
                              </span>
                            )}
                            {event.type === 'relationship' && event.relationType && (
                              <span className="px-1.5 py-0.5 rounded text-xs font-medium bg-purple-100 dark:bg-purple-900 text-purple-800 dark:text-purple-200">
                                {event.relationType.replace(/_/g, ' ')}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        ) : (
          <div className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 p-6">
            <h2 className="text-lg font-semibold text-gray-900 dark:text-white mb-4">Timeline Chart</h2>
            <div className="h-96 bg-gray-50 dark:bg-gray-700 rounded-lg flex items-center justify-center">
              <div className="text-center text-gray-500 dark:text-gray-400">
                <svg className="w-16 h-16 mx-auto mb-4 text-gray-300 dark:text-gray-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
                </svg>
                <p className="text-lg">Chart visualization coming soon</p>
                <p className="text-sm mt-2">Use List view for detailed event browsing</p>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}